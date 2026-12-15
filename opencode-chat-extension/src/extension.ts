import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { readConfig } from './config';
import { OpencodeClient } from './opencodeClient';
import { fetch9RouterModels } from './syncModels';

const SYNCED_MODELS_KEY = 'opencodeChat.syncedModelSpecs';

const VIEW_ID = 'opencodeChat.view';
const CONTAINER_ID = 'opencodeChat';
export const BUILTIN_MODES = ['learn', 'plan', 'build', 'allow', 'godmode'];

let log: vscode.OutputChannel | undefined;
function logger(): vscode.OutputChannel {
  if (!log) log = vscode.window.createOutputChannel('OpenCode Chat');
  return log;
}

interface ServerInfo {
  url: string;
  password: string;
}

function findOpencodeExe(): string {
  const candidates = [
    process.env.APPDATA
      ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe')
      : '',
    path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'opencode';
}

class ServerManager {
  private proc: ChildProcess | undefined;
  private info: ServerInfo | undefined;
  private starting: Promise<ServerInfo> | undefined;

  async ensure(): Promise<ServerInfo> {
    if (this.info) return this.info;
    if (!this.starting) this.starting = this.start();
    return this.starting;
  }

  private start(): Promise<ServerInfo> {
    const cfg = readConfig();
    // Explicit password + URL from settings takes precedence: user-managed server.
    if (cfg.serverPassword && cfg.serverUrl) {
      this.info = { url: cfg.serverUrl, password: cfg.serverPassword };
      return Promise.resolve(this.info);
    }
    return this.spawnServer().catch((e) => {
      // Do not pin a fallback: next attempt must retry spawning.
      this.starting = undefined;
      this.info = undefined;
      throw e;
    });
  }

  private spawnServer(): Promise<ServerInfo> {
    return new Promise((resolve, reject) => {
      const exe = findOpencodeExe();
      const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
      let proc: ChildProcess;
      try {
        proc = spawn(exe, ['serve', '--port', '0', '--hostname', '127.0.0.1'], {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e: any) {
        reject(new Error(`Tidak bisa menjalankan opencode: ${e?.message ?? e}`));
        return;
      }
      this.proc = proc;
      logger().appendLine(`[server] menjalankan: ${exe} serve --port 0 (cwd=${cwd})`);
      let out = '';
      const timer = setTimeout(() => {
        this.stop();
        reject(new Error('opencode serve tidak merespons dalam 30 detik. Cek Output > OpenCode Chat.'));
      }, 30_000);
      proc.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
        const m = out.match(/server listening on (\S+)[\s\S]*?server password (\S+)/);
        if (m) {
          clearTimeout(timer);
          this.info = { url: m[1], password: m[2] };
          logger().appendLine(`[server] siap di ${m[1]}`);
          resolve(this.info);
        }
      });
      proc.stderr?.on('data', (chunk: Buffer) => {
        const line = chunk.toString('utf8').trim();
        if (line) logger().appendLine(`[server] ${line}`);
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        logger().appendLine(`[server] error: ${err.message}`);
        reject(new Error(`Tidak bisa menjalankan opencode (${exe}): ${err.message}`));
      });
      proc.on('exit', (code) => {
        if (!this.info) return;
        this.info = undefined;
        this.starting = undefined;
        this.proc = undefined;
        void code;
      });
    });
  }

  stop(): void {
    try {
      this.proc?.kill();
    } catch {
      /* ignore */
    }
    this.proc = undefined;
    this.info = undefined;
    this.starting = undefined;
  }
}

class OpenCodeViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private sessionId: string | undefined;
  private cancelSource: vscode.CancellationTokenSource | undefined;
  private modelOverride: string | undefined;
  private modeOverride: string | undefined;
  private readonly server = new ServerManager();

  constructor(private readonly context: vscode.ExtensionContext) {}

  private status(text: string, state: 'busy' | 'ok' | 'bad' = 'busy'): void {
    logger().appendLine(`[status] ${text}`);
    this.post({ type: 'status', text, state });
  }

  private postConfig(): void {
    const cfg = readConfig();
    this.post({
      type: 'config',
      model: this.modelOverride ?? cfg.model ?? '',
      mode: this.effectiveMode(),
    });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = loadHtml(this.context);
    logger().appendLine('[view] resolveWebviewView');
    // Start the server immediately; do not depend on the webview 'ready' message.
    void this.ensureServer();
    view.onDidChangeVisibility(() => {
      if (view.visible) {
        logger().appendLine('[view] visible');
        this.postConfig();
        void this.ensureServer();
      }
    });

    view.webview.onDidReceiveMessage((msg: any) => {
      const type: string = msg?.type ?? '';
      if (type === 'ready') {
        this.postConfig();
        void this.ensureServer();
        return;
      }
      if (type === 'newSession') {
        this.cancelSource?.cancel();
        this.sessionId = undefined;
        logger().appendLine('[session] baru (cleared)');
        this.post({ type: 'cleared' });
        this.status('Sesi baru — siap', 'ok');
        return;
      }
      if (type === 'cancel') {
        this.cancelSource?.cancel();
        return;
      }
      if (type === 'send') {
        const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
        if (text) void this.send(text);
      }
      if (type === 'command') {
        const name = typeof msg?.name === 'string' ? msg.name.replace(/^\//, '') : '';
        const args = typeof msg?.args === 'string' ? msg.args : '';
        if (name) void this.runCommand(name, args);
      }
      if (type === 'resume') {
        const id = typeof msg?.sessionId === 'string' ? msg.sessionId : '';
        if (id) {
          this.cancelSource?.cancel();
          this.sessionId = id;
          this.post({ type: 'cleared' });
          this.post({ type: 'notice', message: `Sesi dilanjutkan: ${id}` });
        }
      }
      if (type === 'setModel') {
        const model = typeof msg?.model === 'string' ? msg.model.trim() : '';
        void this.applyModel(model);
      }
      if (type === 'setMode') {
        const mode = typeof msg?.mode === 'string' ? msg.mode.trim().toLowerCase() : '';
        if (mode) void this.applyMode(mode);
      }
    });

    view.onDidDispose(() => {
      this.cancelSource?.cancel();
      this.view = undefined;
    });
  }

  dispose(): void {
    this.cancelSource?.cancel();
    this.server.stop();
  }

  private async ensureServer(): Promise<void> {
    this.status('Menjalankan server OpenCode…');
    try {
      const info = await this.server.ensure();
      this.post({ type: 'server', ok: true, url: info.url });
      this.status('Terhubung — siap', 'ok');
      const client = new OpencodeClient(info.url, info.password);
      const commands = await client.listCommands().catch(() => []);
      this.post({ type: 'commands', list: commands });
      const agents = await client.listAgents().catch(() => [] as string[]);
      const modes = [...BUILTIN_MODES, ...agents.filter((a) => !BUILTIN_MODES.includes(a))];
      this.post({ type: 'modes', list: modes });
    } catch (e: any) {
      this.post({ type: 'server', ok: false, message: e?.message ?? String(e) });
      this.status('Server tidak terhubung', 'bad');
      logger().appendLine(`[server] gagal: ${e?.message ?? e}`);
    }
  }

  private effectiveModel(): string {
    return this.modelOverride ?? readConfig().model;
  }

  private async applyModel(model: string): Promise<void> {
    if (!model) {
      this.modelOverride = undefined;
      this.sessionId = undefined;
      this.postConfig();
      this.post({ type: 'notice', message: 'Model sesi berikutnya: default server' });
      return;
    }
    if (!OpencodeClient.parseModelRef(model)) {
      this.post({
        type: 'notice',
        message: `Format model tidak valid: "${model}". Pakai format provider/model, contoh: /model opencode/muse-ember-1.1-free`,
      });
      return;
    }
    this.modelOverride = model;
    if (this.sessionId) {
      try {
        await this.withClient((c) => c.setSessionModel(this.sessionId!, model));
        logger().appendLine(`[model] sesi aktif -> ${model}`);
        this.postConfig();
        this.post({ type: 'notice', message: `Model sesi aktif diganti: ${model}` });
        return;
      } catch (e: any) {
        logger().appendLine(`[model] switch gagal (${e?.message ?? e}), fallback sesi baru`);
      }
    }
    this.sessionId = undefined;
    this.postConfig();
    this.post({ type: 'notice', message: `Model sesi berikutnya: ${model}` });
  }

  private async applyMode(mode: string): Promise<void> {
    this.modeOverride = mode;
    logger().appendLine(`[mode] ${mode}`);
    if (this.sessionId) {
      try {
        await this.withClient((c) => c.setSessionAgent(this.sessionId!, mode));
        this.postConfig();
        this.post({ type: 'notice', message: `Mode sesi aktif diganti: ${mode}` });
        return;
      } catch (e: any) {
        logger().appendLine(`[mode] switch gagal (${e?.message ?? e}), fallback sesi baru`);
      }
    }
    this.sessionId = undefined;
    this.postConfig();
    this.post({ type: 'notice', message: `Mode sesi berikutnya: ${mode}` });
  }

  private effectiveMode(): string {
    return (this.modeOverride ?? readConfig().mode ?? '').trim().toLowerCase() || 'build';
  }

  private async withClient<T>(
    fn: (client: OpencodeClient, info: ServerInfo) => Promise<T>,
  ): Promise<T> {
    const info = await this.server.ensure();
    return fn(new OpencodeClient(info.url, info.password), info);
  }

  // Slash commands: executed via API endpoints, never sent as chat prompt text.
  private async runCommand(name: string, args: string): Promise<void> {
    try {
      if (name === 'compact') {
        if (!this.sessionId) return this.post({ type: 'notice', message: 'Belum ada sesi aktif untuk /compact.' });
        await this.withClient((c) => c.compact(this.sessionId!));
        this.post({ type: 'notice', message: 'Konteks sesi dipadatkan (/compact).' });
        return;
      }
      if (name === 'interrupt' || name === 'stop') {
        this.cancelSource?.cancel();
        if (this.sessionId) await this.withClient((c) => c.interrupt(this.sessionId!).catch(() => {}));
        this.post({ type: 'notice', message: 'Sesi diinterupsi.' });
        return;
      }
      if (name === 'sessions') {
        const list = await this.withClient((c) => c.listSessions());
        this.post({ type: 'sessions', list });
        return;
      }
      if (name === 'modes' || name === 'mode') {
        if (name === 'mode' && args) {
          await this.applyMode(args.trim().split(/\s+/)[0].toLowerCase());
          return;
        }
        const agents = await this.withClient((c) => c.listAgents().catch(() => [] as string[]));
        const modes = [...BUILTIN_MODES, ...agents.filter((a) => !BUILTIN_MODES.includes(a))];
        this.post({ type: 'modes', list: modes, picker: true });
        return;
      }
      if (name === 'sync') {
        this.status('Sync model dari 9Router…');
        try {
          const synced = await fetch9RouterModels();
          const specs = synced.map((m) => `9router-go/${m.key}`);
          await this.context.globalState.update(SYNCED_MODELS_KEY, specs);
          logger().appendLine(`[sync] 9Router: ${synced.length} model chat tersimpan ke schema cache`);
          this.post({ type: 'models', list: specs });
          this.post({ type: 'notice', message: `Sync selesai: ${synced.length} model chat dari 9Router (skema diperbarui). Klik untuk memilih.` });
        } catch (e: any) {
          this.post({ type: 'error', message: `/sync gagal mengambil model 9Router.\n\n${e?.message ?? e}` });
        }
        return;
      }
      if (name === 'models') {
        let list = await this.withClient((c) => c.listModels());
        if (!list.length) {
          const cached = this.context.globalState.get<string[]>(SYNCED_MODELS_KEY);
          if (cached?.length) list = cached;
        }
        if (!list.length && this.sessionId) {
          const current = await this.withClient((c) => c.getSessionModel(this.sessionId!));
          if (current) list = [current];
        }
        this.post({ type: 'models', list });
        return;
      }
      // Any other name: server command executed through the command endpoint.
      this.cancelSource?.cancel();
      this.cancelSource = new vscode.CancellationTokenSource();
      const token = this.cancelSource.token;
      this.post({ type: 'streamStart' });
      this.status(`Menjalankan /${name}…`);
      try {
        const info = await this.server.ensure();
        const client = new OpencodeClient(info.url, info.password);
        if (!this.sessionId) {
          this.status('Membuat sesi…');
          this.sessionId = await client.createSession(token, this.effectiveModel() || undefined, this.effectiveMode() || undefined);
          logger().appendLine(`[session] ${this.sessionId} agent=${this.effectiveMode()}`);
        }
        this.status('Menunggu respons server…');
        await client.executeCommand(this.sessionId, name, args, (chunk) =>
          this.post({ type: 'chunk', text: chunk }),
          token,
        );
        this.post({ type: 'done' });
      } catch (e: any) {
        this.post({ type: 'error', message: `Gagal menjalankan /${name}.\n\n${e?.message ?? e}` });
        this.post({ type: 'done' });
      } finally {
        this.cancelSource?.dispose();
        this.cancelSource = undefined;
      }
    } catch (e: any) {
      this.post({ type: 'error', message: `Gagal menjalankan /${name}.\n\n${e?.message ?? e}` });
    }
  }

  private post(message: unknown): void {
    this.view?.webview.postMessage(message);
  }

  private async send(text: string): Promise<void> {
    this.cancelSource?.cancel();
    this.cancelSource = new vscode.CancellationTokenSource();
    const token = this.cancelSource.token;
    const cfg = readConfig();

    this.post({ type: 'streamStart' });
    this.status('Menghubungkan ke server…');
    try {
      const info = await this.server.ensure();
      const client = new OpencodeClient(info.url, info.password);
      if (!this.sessionId) {
        this.status('Membuat sesi…');
        this.sessionId = await client.createSession(token, this.effectiveModel() || undefined, this.effectiveMode() || undefined);
        logger().appendLine(`[session] ${this.sessionId} agent=${this.effectiveMode()} model=${this.effectiveModel() || 'default'}`);
      }
      if (token.isCancellationRequested) {
        this.post({ type: 'done' });
        return;
      }
      this.status('Menunggu respons server…');
      await client.sendMessage(this.sessionId, text, (chunk) => this.post({ type: 'chunk', text: chunk }), token);
      this.status('Selesai — siap', 'ok');
      this.post({ type: 'done' });
    } catch (e: any) {
      this.status('Gagal terhubung', 'bad');
      logger().appendLine(`[send] error: ${e?.message ?? e}`);
      const message = `Gagal terhubung ke OpenCode server.\n\n${e?.message ?? e}\n\nDetail: Output panel > "OpenCode Chat".`;
      this.post({ type: 'error', message });
      this.post({ type: 'done' });
    } finally {
      this.cancelSource?.dispose();
      this.cancelSource = undefined;
    }
  }
}

function loadHtml(context: vscode.ExtensionContext): string {
  const file = vscode.Uri.joinPath(context.extensionUri, 'src', 'panel.html');
  let html = fs.readFileSync(file.fsPath, 'utf8');
  const nonce = makeNonce();
  const csp =
    `default-src 'none'; ` +
    `style-src 'unsafe-inline'; ` +
    `script-src 'nonce-${nonce}'`;
  html = html.replace(
    '<meta charset="utf-8" />',
    `<meta charset="utf-8" />\n<meta http-equiv="Content-Security-Policy" content="${csp}" />`,
  );
  return html.replace(/<script>/g, `<script nonce="${nonce}">`);
}

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new OpenCodeViewProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    { dispose: () => provider.dispose() },
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('opencodeChat.openChat', () =>
      vscode.commands.executeCommand(`workbench.view.extension.${CONTAINER_ID}`),
    ),
  );
}

export function deactivate(): void {
  /* server stopped via provider dispose */
}
