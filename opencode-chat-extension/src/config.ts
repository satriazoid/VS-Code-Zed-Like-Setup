import * as vscode from 'vscode';

export interface OpenCodeConfig {
  serverUrl: string;
  model: string;
  serverPassword: string;
  mode: string;
}

export function readConfig(): OpenCodeConfig {
  const cfg = vscode.workspace.getConfiguration('opencodeChat');
  return {
    serverUrl: (cfg.get<string>('serverUrl') || 'http://127.0.0.1:4096').trim(),
    model: (cfg.get<string>('model') || '').trim(),
    serverPassword: (cfg.get<string>('serverPassword') || '').trim(),
    mode: (cfg.get<string>('mode') || '').trim(),
  };
}
