import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { readConfig } from './config';
import { OpencodeClient } from './opencodeClient';

const VIEW_ID = 'opencodeChat.view';
const CONTAINER_ID = 'opencodeChat';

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
      this.starting = undefined;
      // Fall back to configured URL (may fail auth); surface error on send.
      this.info = { url: cfg.serverUrl, password: cfg.serverPassword };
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
      let out = '';
      const timer = setTimeout(() => {
        this.stop();
        reject(new Error('opencode serve tidak merespons dalam 10 detik.'));
      }, 10_000);
      proc.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
        const m = out.match(/server listening on (\S+)[\s\S]*?server password (\S+)/);
        if (m) {
          clearTimeout(timer);
          this.info = { url: m[1], password: m[2] };
          resolve(this.info);
        }
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`Tidak bisa menjalankan opencode: ${err.message}`));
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
  private readonly server = new ServerManager();

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = loadHtml(this.context);

    view.webview.onDidReceiveMessage((msg: any) => {
      const type: string = msg?.type ?? '';
      if (type === 'ready') {
        const cfg = readConfig();
        this.post({ type: 'config', model: cfg.model || 'default' });
        void this.ensureServer();
        return;
      }
      if (type === 'newSession') {
        this.cancelSource?.cancel();
        this.sessionId = undefined;
        this.post({ type: 'cleared' });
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
        this.modelOverride = model || undefined;
        // Current server session is bound to its model; start fresh next message.
        this.sessionId = undefined;
        this.post({ type: 'config', model: model || 'default' });
        this.post({ type: 'notice', message: model ? `Model sesi berikutnya: ${model}` : 'Model sesi berikutnya: default server' });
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
    try {
      const info = await this.server.ensure();
      this.post({ type: 'server', ok: true, url: info.url });
      const client = new OpencodeClient(info.url, info.password);
      const commands = await client.listCommands().catch(() => []);
      this.post({ type: 'commands', list: commands });
    } catch (e: any) {
      this.post({ type: 'server', ok: false, message: e?.message ?? String(e) });
    }
  }

  private effectiveModel(): string {
    return this.modelOverride ?? readConfig().model;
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
      if (name === 'models') {
        const list = await this.withClient((c) => c.listModels());
        this.post({ type: 'models', list });
        return;
      }
      // Any other name: server command executed through the command endpoint.
      this.cancelSource?.cancel();
      this.cancelSource = new vscode.CancellationTokenSource();
      const token = this.cancelSource.token;
      this.post({ type: 'streamStart' });
      try {
        const info = await this.server.ensure();
        const client = new OpencodeClient(info.url, info.password);
        if (!this.sessionId) {
          this.sessionId = await client.createSession(token, this.effectiveModel() || undefined);
        }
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
    try {
      const info = await this.server.ensure();
      const client = new OpencodeClient(info.url, info.password);
      if (!this.sessionId) this.sessionId = await client.createSession(token, this.effectiveModel() || undefined);
      if (token.isCancellationRequested) {
        this.post({ type: 'done' });
        return;
      }
      await client.sendMessage(this.sessionId, text, (chunk) => this.post({ type: 'chunk', text: chunk }), token);
      this.post({ type: 'done' });
    } catch (e: any) {
      const message = `Gagal terhubung ke OpenCode server.\n\n${e?.message ?? e}`;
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
