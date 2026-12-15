# OpenCode Chat

Panel chat di **secondary sidebar kanan** VS Code (seperti Copilot Chat) dengan engine **OpenCode v2 server**. Server dijalankan otomatis oleh extension; tidak perlu login Copilot.

## Cara pakai

1. Pastikan `opencode` terinstall (`@opencode/cli`).
2. Build & install:

   ```powershell
   cd opencode-chat-extension
   pnpm run compile
   pnpm dlx @vscode/vsce package --no-dependencies --allow-missing-repository
   code --install-extension opencode-chat-0.3.0.vsix --force
   ```

3. Restart VS Code, lalu `Ctrl+Shift+P` → **Buka Chat OpenCode** (atau `Ctrl+Shift+Alt+O`).
4. Ketik pesan → Enter. Respons tampil streaming di panel.

## Slash commands

Ketik `/` di input untuk membuka palette. Perintah dieksekusi langsung
(lokal / API / endpoint command server) — **tidak dikirim sebagai prompt ke agent**.

| Perintah | Efek | Jalur |
|---|---|---|
| `/new` | Sesi baru | lokal |
| `/clear` | Bersihkan tampilan, sesi tetap | lokal |
| `/help` | Daftar semua perintah | lokal |
| `/copy` | Salin jawaban terakhir | lokal |
| `/export` | Salin transkrip | lokal |
| `/status` | Status server/model/sesi | lokal |
| `/mode <nama>` / `/modes` | Mode agent (`learn`/`plan`/`build`/`allow`/`godmode`) untuk sesi berikutnya; ketik `/mode le` menampilkan saran mode, dan chip mode di composer membuka picker semua mode | lokal → `agent` saat create session |
| `/model provider/model` | Ganti model sesi aktif (atau sesi berikutnya bila belum ada sesi). Tanpa argumen: tampilkan daftar | `POST /api/session/:id/model` |
| `/sync` | Ambil model live dari 9Router (`providers.9router-go` di `~/.config/opencode/opencode.jsonc`, `GET {baseURL}/models`), perbarui cache skema model extension, tampilkan sebagai picker `/model` | `GET 9Router /models` |
| `/models` | Daftar model (klik untuk memilih) | `GET /api/model` |
| `/sessions` | Daftar sesi (klik untuk melanjutkan) | `GET /api/session` |
| `/compact` | Padatkan konteks sesi | `POST /api/session/:id/compact` |
| `/stop`, `/interrupt` | Interupsi sesi | `POST /api/session/:id/interrupt` |
| `/<command lain>` | Semua command dari server (`GET /api/command`): custom command, skill, MCP — mis. `/init`, `/review` bila terdaftar | `POST /api/session/:id/command {name, text}` |

Navigasi palette: ↑/↓ + Enter, atau klik. Esc menutup. Perintah tak dikenal
ditolak di UI dan tidak pernah masuk ke agent.

## Setting

| Key | Default | Fungsi |
|---|---|---|
| `opencodeChat.serverUrl` | `http://127.0.0.1:4096` | Base URL server eksternal (hanya dipakai bila `serverPassword` diisi) |
| `opencodeChat.serverPassword` | _(kosong)_ | Password `opencode serve` eksternal. Jika diisi, extension tidak menjalankan server sendiri |
| `opencodeChat.model` | _(kosong)_ | Model default, format `provider/model` |
| `opencodeChat.mode` | `build` | Mode/agent default sesi baru |

Status proses (server dijalankan, sesi dibuat, menunggu respons, selesai/gagal)
tampil di toolbar panel dan tercatat di Output panel **OpenCode Chat**.

## Chat native VS Code (Copilot Chat)

Selain sidebar sendiri, extension juga mendaftar ke chat native VS Code lewat dua jalur resmi:

- **Chat participant `@opencode`** — di chat bawaan (`Ctrl+Alt+I`), ketik `@opencode <pertanyaan>`. Subcommand: `/sync`, `/models`, `/new`. Handler meneruskan ke `opencode serve` lokal yang sama dan me-stream Markdown ke panel native.
- **Language Model provider `opencode`** — model-model 9Router (dari cache `/sync` atau skema `providers.9router-go`) muncul di model picker chat native, lengkap dengan pencarian. Memilih model di sana mengarahkan sesi OpenCode ke model tersebut (`POST /api/session/:id/model`).

Batasan platform: UI chat native tetap milik GitHub Copilot Chat (tidak bisa diganti/branding ulang lewat API), dan model dari LM Chat Provider API saat ini tersedia untuk akun Copilot individual (Free/Pro/Pro+ terdaftar) — sign-in GitHub tetap diperlukan untuk membuka chat native, tetapi tidak harus berbayar. Bypass total (mengganti panel Copilot dengan extension lain) tidak disediakan API VS Code.

## Cara kerja

- `viewsContainers.secondarySidebar` + WebviewView → panel di sidebar kanan, gaya native chat.
- Extension menjalankan `opencode serve --port 0 --hostname 127.0.0.1`, membaca URL & password dari stdout, lalu memakai `Authorization: Basic base64("opencode:<password>")`.
- Prompt: `POST /api/session/:id/prompt {text}` lalu poll `GET /api/session/:id/message` dan stream delta teksassistant.
- Slash command server: `POST /api/session/:id/command {name, text}` (bukan prompt).
- Server milik extension dihentikan saat extension deactivate.

## Batas

- Inline completion & fitur Copilot lain tidak termasuk; ini panel chat sendiri.
- Multimodal (gambar/file) belum didukung.
