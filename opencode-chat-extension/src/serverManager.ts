import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { readConfig } from './config';

export interface ServerInfo {
  url: string;
  password: string;
}

let log: vscode.OutputChannel | undefined;
export function getLog(): vscode.OutputChannel {
  if (!log) log = vscode.window.createOutputChannel('OpenCode Chat');
  return log;
}

export function findOpencodeExe(): string {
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

export class ServerManager {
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
      getLog().appendLine(`[server] menjalankan: ${exe} serve --port 0 (cwd=${cwd})`);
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
          getLog().appendLine(`[server] siap di ${m[1]}`);
          resolve(this.info);
        }
      });
      proc.stderr?.on('data', (chunk: Buffer) => {
        const line = chunk.toString('utf8').trim();
        if (line) getLog().appendLine(`[server] ${line}`);
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        getLog().appendLine(`[server] error: ${err.message}`);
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
