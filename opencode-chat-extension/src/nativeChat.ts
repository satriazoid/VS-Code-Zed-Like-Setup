import * as vscode from 'vscode';
import { readConfig } from './config';
import { OpencodeClient } from './opencodeClient';
import { ServerManager, ServerInfo, getLog } from './serverManager';
import { fetch9RouterModels, read9RouterProvider } from './syncModels';

const SYNCED_MODELS_KEY = 'opencodeChat.syncedModelSpecs';
const PARTICIPANT_ID = 'opencode-chat.opencode';

function textOfPart(part: unknown): string {
  if (part instanceof vscode.LanguageModelTextPart) return part.value;
  const v = (part as any)?.value;
  return typeof v === 'string' ? v : '';
}

function lastUserText(messages: readonly vscode.LanguageModelChatRequestMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === vscode.LanguageModelChatMessageRole.User) {
      return m.content.map(textOfPart).join('').trim();
    }
  }
  const last = messages[messages.length - 1];
  return last ? last.content.map(textOfPart).join('').trim() : '';
}

// Bridges the native VS Code Chat view to the local OpenCode server:
//  - Chat participant `@opencode` (mention inside Copilot Chat)
//  - Language Model provider `opencode` (models appear in the model picker)
export class NativeBridge {
  private sessionId: string | undefined;
  private sessionModel: string | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly server: ServerManager,
  ) {}

  private async ask(
    text: string,
    token: vscode.CancellationToken,
    onChunk: (chunk: string) => void,
    modelSpec?: string,
  ): Promise<void> {
    const info: ServerInfo = await this.server.ensure();
    const client = new OpencodeClient(info.url, info.password);
    const cfg = readConfig();
    const desired = modelSpec || cfg.model || undefined;

    if (!this.sessionId) {
      this.sessionId = await client.createSession(token, desired, cfg.mode || undefined);
      this.sessionModel = desired;
      getLog().appendLine(`[native] sesi baru ${this.sessionId} model=${desired || 'default'} agent=${cfg.mode || 'build'}`);
    } else if (desired && desired !== this.sessionModel) {
      try {
        await client.setSessionModel(this.sessionId, desired);
        this.sessionModel = desired;
        getLog().appendLine(`[native] model sesi -> ${desired}`);
      } catch {
        this.sessionId = await client.createSession(token, desired, cfg.mode || undefined);
        this.sessionModel = desired;
      }
    }
    await client.sendMessage(this.sessionId, text, onChunk, token);
  }

  registerParticipant(): vscode.Disposable {
    const handler: vscode.ChatRequestHandler = async (request, _context, stream, token) => {
      try {
        if (request.command === 'new') {
          this.sessionId = undefined;
          this.sessionModel = undefined;
          stream.markdown('Sesi OpenCode baru dimulai. Kirim pesan berikutnya untuk mulai.');
          return {};
        }
        if (request.command === 'sync') {
          const synced = await fetch9RouterModels();
          const specs = synced.map((m) => `9router-go/${m.key}`);
          await this.context.globalState.update(SYNCED_MODELS_KEY, specs);
          stream.markdown(
            `Sync selesai: **${synced.length} model chat** dari 9Router tersimpan ke skema. Pilih lewat model picker atau perintah \`/model 9router-go/<nama>\` di sidebar OpenCode Chat.`,
          );
          return {};
        }
        if (request.command === 'models') {
          const specs = this.cachedSpecs();
          if (specs.length) {
            stream.markdown(`**${specs.length} model terdaftar.**\n\n` + specs.slice(0, 50).map((s) => `- \`${s}\``).join('\n') + (specs.length > 50 ? `\n\n…dan ${specs.length - 50} lainnya. Gunakan model picker (judul chat) untuk memilih.` : ''));
          } else {
            stream.markdown('Belum ada daftar model. Jalankan `/sync` (di participant ini atau sidebar OpenCode Chat).');
          }
          return {};
        }
        const prompt = (request.prompt || '').trim();
        if (!prompt) {
          stream.markdown('Ketik pertanyaan setelah `@opencode`, atau pakai `/sync`, `/models`, `/new`.');
          return {};
        }
        await this.ask(prompt, token, (chunk) => stream.markdown(chunk));
      } catch (e: any) {
        stream.markdown(`\n\n⚠ Gagal terhubung ke OpenCode server: ${e?.message ?? e}`);
        getLog().appendLine(`[native] error: ${e?.message ?? e}`);
      }
      return {};
    };

    const participant = vscode.chat.createChatParticipant(PARTICIPANT_ID, handler);
    participant.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.svg');
    return participant;
  }

  private cachedSpecs(): string[] {
    const cached = this.context.globalState.get<string[]>(SYNCED_MODELS_KEY);
    if (cached?.length) return cached;
    const prov = read9RouterProvider();
    return prov ? prov.schema.map((m) => `9router-go/${m.key}`) : [];
  }

  readonly lmProvider: vscode.LanguageModelChatProvider = {
    provideLanguageModelChatInformation: async () => {
      const specs = this.cachedSpecs();
      const fallback = readConfig().model || 'opencode/muse-ember-1.1-free';
      const list = specs.length ? specs : [fallback];
      return list.map((spec) => {
        const name = spec.split('/').pop() || spec;
        const info: vscode.LanguageModelChatInformation = {
          id: spec,
          name,
          family: '9router',
          version: '1',
          maxInputTokens: 124000,
          maxOutputTokens: 4096,
          detail: spec,
          capabilities: { toolCalling: false },
        };
        return info;
      });
    },

    provideLanguageModelChatResponse: async (model, messages, _options, progress, token) => {
      const text = lastUserText(messages);
      if (!text) return;
      await this.ask(
        text,
        token,
        (chunk) => progress.report(new vscode.LanguageModelTextPart(chunk)),
        model.id,
      );
    },

    provideTokenCount: async (_model, text) => {
      const s =
        typeof text === 'string'
          ? text
          : (text as vscode.LanguageModelChatRequestMessage).content.map(textOfPart).join('');
      return Math.ceil(s.length / 4);
    },
  };
}
