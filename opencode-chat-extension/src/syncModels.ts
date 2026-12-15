import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface SyncedModel {
  key: string; // schema key under providers.9router-go.models
  modelID: string; // live id from 9Router
  name: string;
}

const CHAT_EXCLUDE = /(\/image\/|\/video\/|-tts[:\b]|tts[:/]|text-to-speech|speech|-image[:\b]|image-2|flux-|seedream|hailuo|kling|veo|sora|translate|content-safety|midjourney|ideogram|recraft|stability|playground)/i;

export function isChatModel(id: string): boolean {
  return !CHAT_EXCLUDE.test(id);
}

function stripJsonc(s: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const n = s[i + 1] || '';
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += c;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

interface ProviderSettings {
  baseURL?: string;
  apiKey?: string;
  models?: Record<string, { modelID?: string; name?: string }>;
}

export function read9RouterProvider(): { baseURL: string; apiKey: string; schema: SyncedModel[] } | undefined {
  const cfgPath = path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc');
  let cfg: any;
  try {
    cfg = JSON.parse(stripJsonc(fs.readFileSync(cfgPath, 'utf8')));
  } catch {
    return undefined;
  }
  const prov: { settings?: ProviderSettings; models?: ProviderSettings['models'] } | undefined =
    cfg?.providers?.['9router-go'];
  const baseURL = prov?.settings?.baseURL;
  const apiKey = prov?.settings?.apiKey;
  if (!baseURL || !apiKey || !prov) return undefined;
  const schema: SyncedModel[] = Object.entries(prov.models || {}).map(([key, v]: [string, any]) => ({
    key,
    modelID: typeof v?.modelID === 'string' ? v.modelID : key,
    name: typeof v?.name === 'string' ? v.name : key,
  }));
  return { baseURL: baseURL.replace(/\/+$/, ''), apiKey, schema };
}

// Fetch live model ids from 9Router (OpenAI-compatible GET /models).
export async function fetch9RouterModels(): Promise<SyncedModel[]> {
  const prov = read9RouterProvider();
  if (!prov) throw new Error('Provider 9router-go tidak ditemukan di ~/.config/opencode/opencode.jsonc');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(`${prov.baseURL}/models`, {
      headers: { authorization: `Bearer ${prov.apiKey}` },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} saat mengambil model 9Router`);
    const j: any = await res.json().catch(() => null);
    const arr: any[] = Array.isArray(j?.data) ? j.data : [];
    const liveIds = arr.map((x) => (typeof x === 'string' ? x : x?.id)).filter((x: any) => typeof x === 'string') as string[];
    const byModelID = new Map(prov.schema.map((m) => [m.modelID, m]));
    const out: SyncedModel[] = [];
    for (const id of liveIds) {
      if (!isChatModel(id)) continue;
      const known = byModelID.get(id);
      if (known) out.push(known);
      else {
        const last = id.split('/').pop() || id;
        out.push({ key: last, modelID: id, name: last });
      }
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}
