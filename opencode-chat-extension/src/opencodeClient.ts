import * as vscode from 'vscode';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

function assistantText(msg: any): string {
  if (!msg || msg.type !== 'assistant') return '';
  const parts: any[] = Array.isArray(msg.content) ? msg.content : [];
  return parts
    .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
}

export interface ServerCommandInfo {
  name: string;
  description: string;
  source: string;
}

export interface SessionInfo {
  id: string;
  title: string;
}

// OpenCode v2 HTTP API client.
// Auth: Authorization: Basic base64("opencode:<server password>")
export class OpencodeClient {
  constructor(
    private baseUrl: string,
    private password?: string,
  ) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/+$/, '')}${path}`;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.password) {
      h.Authorization = 'Basic ' + Buffer.from(`opencode:${this.password}`).toString('base64');
    }
    return h;
  }

  private async getJson(path: string, signal?: AbortSignal): Promise<any> {
    const res = await fetch(this.url(path), { headers: this.headers(), signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
    return res.json().catch(() => null);
  }

  async listAgents(): Promise<string[]> {
    const j: any = await this.getJson('/api/agent');
    const arr: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
    return arr.filter((a) => a && typeof a.name === 'string').map((a) => a.name);
  }

  async createSession(
    cancellation: vscode.CancellationToken,
    model?: string,
    agent?: string,
  ): Promise<string> {
    const abort = new AbortController();
    const sub = cancellation.onCancellationRequested(() => abort.abort());
    try {
      const body: Record<string, unknown> = {};
      if (agent) body.agent = agent;
      if (model) {
        const idx = model.indexOf('/');
        if (idx > 0) {
          body.model = { providerID: model.slice(0, idx), id: model.slice(idx + 1) };
        }
      }
      const res = await fetch(this.url('/api/session'), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
      const data: any = await res.json();
      const id: string | undefined = data?.data?.id ?? data?.id;
      if (!id) throw new Error('Session id tidak ada di respons server.');
      return id;
    } finally {
      sub.dispose();
    }
  }

  async listCommands(): Promise<ServerCommandInfo[]> {
    const j: any = await this.getJson('/api/command');
    const arr: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
    return arr
      .filter((c) => c && typeof c.name === 'string')
      .map((c) => ({
        name: c.name,
        description: typeof c.description === 'string' ? c.description : '',
        source: typeof c.source === 'string' ? c.source : 'server',
      }));
  }

  async listSessions(): Promise<SessionInfo[]> {
    const j: any = await this.getJson('/api/session');
    const arr: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
    return arr
      .filter((s) => s && typeof s.id === 'string')
      .map((s) => ({ id: s.id, title: typeof s.title === 'string' && s.title ? s.title : s.id }));
  }

  async listModels(): Promise<string[]> {
    const flatten = (arr: any[]): string[] => {
      const out: string[] = [];
      for (const m of arr) {
        if (typeof m === 'string') out.push(m);
        else if (m && typeof m.id === 'string') {
          out.push(m.providerID ? `${m.providerID}/${m.id}` : m.id);
        }
      }
      return out;
    };
    const j: any = await this.getJson('/api/model');
    const arr: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
    const direct = flatten(arr);
    if (direct.length) return direct;

    // Some server builds only populate /api/provider with nested models.
    try {
      const pj: any = await this.getJson('/api/provider');
      const parr: any[] = Array.isArray(pj?.data) ? pj.data : Array.isArray(pj) ? pj : [];
      const out: string[] = [];
      for (const p of parr) {
        if (!p || typeof p.id !== 'string') continue;
        const models: any[] = Array.isArray(p.models)
          ? p.models
          : p.models && typeof p.models === 'object'
            ? Object.values(p.models)
            : [];
        for (const m of models) {
          if (typeof m === 'string') out.push(`${p.id}/${m}`);
          else if (m && typeof m.id === 'string') out.push(`${p.id}/${m.id}`);
        }
      }
      return out;
    } catch {
      return direct;
    }
  }

  static parseModelRef(spec: string): { providerID: string; id: string } | undefined {
    const idx = spec.indexOf('/');
    if (idx <= 0) return undefined;
    return { providerID: spec.slice(0, idx), id: spec.slice(idx + 1) };
  }

  // POST /api/session/:id/model {model:{providerID,id}} -> 204
  async setSessionModel(sessionId: string, spec: string): Promise<void> {
    const ref = OpencodeClient.parseModelRef(spec);
    if (!ref) throw new Error(`Format model harus provider/model, diterima: ${spec}`);
    const res = await fetch(this.url(`/api/session/${encodeURIComponent(sessionId)}/model`), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ model: ref }),
    });
    if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
  }

  // POST /api/session/:id/agent {agent} -> 204
  async setSessionAgent(sessionId: string, agent: string): Promise<void> {
    const res = await fetch(this.url(`/api/session/${encodeURIComponent(sessionId)}/agent`), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ agent }),
    });
    if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
  }

  async getSessionModel(sessionId: string): Promise<string | undefined> {
    try {
      const j: any = await this.getJson(`/api/session/${encodeURIComponent(sessionId)}`);
      const m = j?.data?.model;
      if (m && typeof m.id === 'string') return m.providerID ? `${m.providerID}/${m.id}` : m.id;
      return undefined;
    } catch {
      return undefined;
    }
  }

  async interrupt(sessionId: string): Promise<void> {
    const res = await fetch(this.url(`/api/session/${encodeURIComponent(sessionId)}/interrupt`), {
      method: 'POST',
      headers: this.headers(),
    });
    if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
  }

  async compact(sessionId: string): Promise<void> {
    const res = await fetch(this.url(`/api/session/${encodeURIComponent(sessionId)}/compact`), {
      method: 'POST',
      headers: this.headers(),
    });
    if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
  }

  async sendMessage(
    sessionId: string,
    prompt: string,
    onToken: (text: string) => void,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    await this.runAndPoll(
      sessionId,
      async (signal) => {
        const res = await fetch(this.url(`/api/session/${encodeURIComponent(sessionId)}/prompt`), {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ text: prompt }),
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
      },
      onToken,
      cancellation,
    );
  }

  // Execute a server slash command (custom command / builtin template).
  // This goes through the command endpoint, NOT as a chat prompt.
  async executeCommand(
    sessionId: string,
    name: string,
    args: string,
    onToken: (text: string) => void,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    await this.runAndPoll(
      sessionId,
      async (signal) => {
        const res = await fetch(this.url(`/api/session/${encodeURIComponent(sessionId)}/command`), {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ name, text: args }),
          signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await safeText(res)}`);
      },
      onToken,
      cancellation,
    );
  }

  private async existingAssistantIds(sessionId: string, signal: AbortSignal): Promise<Set<string>> {
    try {
      const mj: any = await this.getJson(`/api/session/${encodeURIComponent(sessionId)}/message`, signal);
      const msgs: any[] = Array.isArray(mj?.data) ? mj.data : [];
      return new Set(msgs.filter((m) => m.type === 'assistant').map((m) => m.id));
    } catch {
      return new Set();
    }
  }

  private async runAndPoll(
    sessionId: string,
    run: (signal: AbortSignal) => Promise<void>,
    onToken: (text: string) => void,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const abort = new AbortController();
    const sub = cancellation.onCancellationRequested(() => abort.abort());
    try {
      const baseline = await this.existingAssistantIds(sessionId, abort.signal);
      const startedAt = Date.now();
      await run(abort.signal);

      const emitted = new Map<string, number>();
      const deadline = Date.now() + 180_000;
      while (!abort.signal.aborted && Date.now() < deadline) {
        const mj: any = await this.getJson(
          `/api/session/${encodeURIComponent(sessionId)}/message`,
          abort.signal,
        );
        const msgs: any[] = Array.isArray(mj?.data) ? mj.data : [];

        let finished = false;
        for (const m of msgs) {
          if (baseline.has(m.id)) continue;
          const text = assistantText(m);
          if (!text) continue;
          const prev = emitted.get(m.id) ?? 0;
          if (text.length > prev) {
            onToken(text.slice(prev));
            emitted.set(m.id, text.length);
          }
          if (m.time?.completed) finished = true;
        }
        if (msgs.some((m) => m.type === 'idle' && m.time?.created >= startedAt)) finished = true;
        if (finished && emitted.size > 0) return;
        if (finished && Date.now() - startedAt > 3000) {
          onToken('Perintah selesai tanpa output dari server.');
          return;
        }
        await delay(700);
      }
      if (abort.signal.aborted) return;
      if (emitted.size === 0) {
        onToken('Server tidak mengembalikan jawaban. Coba lagi atau sesi baru.');
      }
    } finally {
      sub.dispose();
    }
  }
}
