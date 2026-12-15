# VS Code Zed-Like Minimal Setup (2026 Edition)

> Konfigurasi VS Code minimalis terinspirasi Zed Editor - clean UI, smooth scroll, terminal split-view kanan, Nushell default, dan Discord Rich Presence stabil tanpa status bar berisik.

![VS Code Zed Theme](https://img.shields.io/badge/Theme-ZED%20One%20Dark-1a1b26?style=flat-square)
![Platform](https://img.shields.io/badge/Platform-Windows-0078d4?style=flat-square)

---

## Preview UI

>  Semua screenshot disimpan di folder [`./images/`](./images/)

### Tampilan Utama Clean Editor + Terminal Kanan

![Main UI](image/main-ui.png)

**Ciri khas:**
- ❌ Tidak ada tab bar (`workbench.editor.showTabs: "none"`)
- ❌ Tidak ada status bar (`workbench.statusBar.visible: false`)
- ✅ Minimap hanya blok warna, muncul jelas saat hover
- ✅ Scrollbar 6px, auto-hide saat tidak aktif
- ✅ Terminal split di sisi kanan (Zed-style) dengan Nushell
- ✅ Activity Bar compact, navigasi minimalis ala macOS

## Fitur Utama

| Kategori | Fitur |
| :--- | :--- |
| **UI Declutter** | No status bar, no tabs, compact menu bar, hidden view containers |
| **Scroll Enhanced** | Smooth scrolling, fast scroll (Alt+wheel), minimap click-to-jump |
| **Terminal** | Split-view kanan, Nushell default, FiraCode Nerd Font |
| **Discord Presence** | Crawl's Discord Presence, anti-idle, deteksi `.ipynb` khusus Data Science |
| **Editor** | Line numbers normal, auto-save, bracket pair disabled, indent guides off |
| **Navigation** | File nesting, auto-reveal focus, compact explorer, outline/timeline hidden |

---

## Prasyarat

### Extension Wajib

| Extension | ID Marketplace | Fungsi |
| :--- | :--- | :--- |
| **ZED One Theme Dark** | *(search "ZED One Theme")* | Tema utama dark minimalis |
| **Material Icon Theme** | `PKief.material-icon-theme` | Icon file/folder modern |
| **Discord Presence** | `icrawl.discord-vscode` | Rich Presence stabil + deteksi .ipynb |
| **vscode-pets** | `tonybaloney.vscode-pets` | Pet putih di editor (opsional) |
| **Custom CSS and JS Loader** | `be5invis.vscode-custom-css` | Perkecil icon activity bar jadi 16px |

### Extension Pendukung (Opsional)

- `ritwickdey.LiveServer` - Live preview HTML
- `formulahendry.code-runner` - Run code snippet
- `ms-vscode.cpptools` - C/C++ IntelliSense
- `ms-vscode.cmake-tools` - CMake integration
- `redhat.vscode-community-server-connector` - Server connector
- `RooVeterinaryInc.roo-cline` - AI coding assistant

### Font & Shell

- **[FiraCode Nerd Font](https://www.nerdfonts.com/font-downloads)** - untuk terminal dengan icon support
- **[Nushell](https://www.nushell.sh/)** - shell modern, ringan, dan customizable (default terminal)

### External Tools (Windows)

- [Git for Windows](https://git-scm.com/download/win)
- [MSYS2](https://www.msys2.org/) - untuk bash profile tambahan & compiler GCC
- MinGW-w64 via MSYS2 (`ucrt64`) - compiler C/C++

---

## Instalasi

### 1. Backup Settings Lama (Wajib)

```powershell
Copy-Item "$env:APPDATA\Code\User\settings.json" "$env:APPDATA\Code\User\settings.json.bak.$(Get-Date -Format 'yyyyMMdd')"
```

### 2. Icon Activity Bar 16px (patch CSS inline)

VS Code hardcode ukuran ikon activity bar 24px (`.action-label.codicon{font-size:24px}`) dan ikon extension dirender sebagai `mask-image` dengan `mask-size:auto` (= 24px intrinsic). Tidak ada setting resmi untuk ukuran ini.

Jalankan script:

```powershell
cd scripts
powershell -ExecutionPolicy Bypass -File .\apply-activitybar-css.ps1
```

Lalu `Ctrl+Shift+P` -> **Developer: Reload Window**.

Script melakukan:

1. Deteksi instalasi VS Code (`%LOCALAPPDATA%\Programs\Microsoft VS Code`, `Program Files`, `Program Files (x86)`; atau `-CodeRoot "<folder>"`)
2. Backup `workbench.html` -> `workbench.html.bak` (sekali)
3. Sisipkan CSS dari [`custom/activitybar.css`](./custom/activitybar.css) ke `workbench.html` di antara marker `CUSTOM_CSS_START` / `CUSTOM_CSS_END`
4. Aman dijalankan ulang: blok lama diganti, bukan ditumpuk

Batalkan patch:

```powershell
powershell -ExecutionPolicy Bypass -File .\apply-activitybar-css.ps1 -Restore
```

Isi `custom/activitybar.css`:

```css
.monaco-workbench .activitybar .action-label.codicon {
  font-size: 16px !important;
}

.monaco-workbench .activitybar .uri-icon,
.monaco-workbench .activitybar .action-label.uri-icon {
  -webkit-mask-size: 16px 16px !important;
  mask-size: 16px 16px !important;
  -webkit-mask-position: center center !important;
  mask-position: center center !important;
  -webkit-mask-repeat: no-repeat !important;
  mask-repeat: no-repeat !important;
}
```

Catatan teknis:

- Ikon extension (Python, Laragon) bukan `background-image`, tapi `mask-image`. Ukuran dikontrol `mask-size`, bukan `background-size`.
- Jangan override `width`/`height`/`margin`/`z-index` item activity bar: itu membuat ikon saling menimpa.
- `mask-size: 16px` sebanding dengan glyph codicon 16px. 14px terlalu kecil, 18px kelewat besar.
- Patch hilang setiap update VS Code; jalankan ulang script lalu reload. Banner "installation corrupt" hanya muncul jika ada yang mengubah `workbench.html`; abaikan atau jalankan `-Restore`.