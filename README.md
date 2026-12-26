<div align="center">

<img src="docs/images/icon.svg" width="128" height="128" alt="GarlicTransfer">

# GarlicTransfer

**Upload and download PS5 saves to a latest-firmware console. Without a jailbreak.**

[![Latest release](https://img.shields.io/github/v/release/earthonion/GarlicTransfer?style=for-the-badge&label=latest&color=8a5cf6)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Total downloads](https://img.shields.io/github/downloads/earthonion/GarlicTransfer/total?style=for-the-badge&label=downloads&color=2ea44f)](https://github.com/earthonion/GarlicTransfer/releases)
[![Latest release downloads](https://img.shields.io/github/downloads/earthonion/GarlicTransfer/latest/total?style=for-the-badge&label=latest%20release&color=0a84ff)](https://github.com/earthonion/GarlicTransfer/releases/latest)

[![Windows](https://img.shields.io/badge/Windows-0078D4?style=flat-square&logo=windows&logoColor=white)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-000000?style=flat-square&logo=apple&logoColor=white)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Linux](https://img.shields.io/badge/Linux-FCC624?style=flat-square&logo=linux&logoColor=black)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Android](https://img.shields.io/badge/Android-3DDC84?style=flat-square&logo=android&logoColor=white)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![iOS](https://img.shields.io/badge/iOS%20%2F%20iPadOS-007AFF?style=flat-square&logo=apple&logoColor=white)](#ios--ipados)
[![License: GPL-3.0](https://img.shields.io/github/license/earthonion/GarlicTransfer?style=flat-square&color=blue)](LICENSE)

<a href="https://github.com/earthonion/GarlicTransfer/releases/latest"><strong>Download</strong></a> · <a href="https://github.com/earthonion/GarlicTransfer/issues/new">Report a bug</a> · <a href="https://garlicsaves.com">GarlicSaves</a> · <a href="https://ko-fi.com/earthonion">Support</a>

[English](README.md) | [简体中文](readme/README.zh-CN.md) | [Português (Brasil)](readme/README.pt-BR.md)

</div>

> [!NOTE]
> **THIS ONLY WORKS ON LATEST FIRMWARE**
> Do not use Sony blocking DNS for this tool

GarlicTransfer is a desktop application (Tauri v2: Rust and TypeScript) for downloading PS5 save containers to a PC and uploading selected saves back to a console through Sony's Data Transfer protocol. It supports local PPR oracles on a jailbroken PS5 and volunteer workers through HTOS.

This is research software. Back up your saves before using Upload. Upload can overwrite or remove console save data, and the workflow intentionally asks you to delete the original saves first.

## Features

- Console discovery over DDP (`SRCH`) with firmware display and an optional manual-IP drawer.
- Per-console profiles keyed by host ID; each profile has separate metadata, manifests, and saves.
- Offline PS4/PS5 title names from [PlayStation-Titles](https://github.com/andshrew/PlayStation-Titles).
- A persistent console-to-PC session: browse once, then download one or more saves without re-entering Data Transfer mode.
- Multi-save upload selection with filtered metadata and selectable destination users.
- External single-save and multi-file folder uploads for one PPSA title, with per-file transfer metadata and fresh staging.
- A local-save library with per-file export and confirmed import replacement.
- Filtered upload metadata and save-only transfer behavior based on a captured working transfer.
- Automatic source power signal and optional clean `DisconnectPS5` reboot after downloading.
- Local or volunteer PPR oracle support.

Console-to-PC downloading has been exercised on 13.60. On one tested 14.22 console, browsing from the home screen and downloading the save list worked with the decimal PSN account ID. GarlicTransfer accepts that ID directly or reads it from a standard PS4 USB backup folder. The one-time Data Transfer menu pairing alternative is experimental: its listener has automated protocol tests but has not yet completed a live PS5 pairing. Other firmware versions use the inferred major-version mapping and remain unverified.

## Guided Save (desktop)

Guided Save puts the GarlicSaves authorization, the PS5 pairing and the replacement by a community save on one page.

1. Open **Guided Save**, sign in to GarlicSaves, discover your PS5, and pair it if needed.
2. Choose **Read games from PS5**, then select a game and its console user.
3. Games with a Save DB match appear first. Choose a community save, or **Import my own save** beside a game to use a local encrypted save or ZIP. **Show all games** lets you import for games without a community save.
4. Select **Back up & prepare replacement**. The original files of the game and the console manifest are downloaded to a separate folder under **Guided Backups** in your save storage. The replacement is then encrypted for the account of that PS5 user.
5. Once the backup and the replacement are ready, select **Upload to PS5** and follow the Data Transfer prompts of the console. Keep the original backup, especially if the console asks you to delete the existing save before the import.

The server answers `GET /api/v1/savedb?title_id=…&page=…` (the catalog of a game) and `GET /api/v1/savedb/<entry_id>/download?title_id=…` (a ZIP), with the worker key of the installation.

## iOS / iPadOS

Native PS5 save management for iPhone and iPad. The iOS port was started by [@jxzvyy](https://github.com/jxzvyy) (formerly jxz4y), who stopped working on it in December 2026. It is built from [`ios/`](ios/) in this repository and published with every GarlicTransfer release.

[![Download the IPA](https://img.shields.io/github/v/release/earthonion/GarlicTransfer?style=for-the-badge&label=Download%20IPA&logo=apple&color=007AFF)](https://github.com/earthonion/GarlicTransfer/releases/latest)
[![Report an Issue](https://img.shields.io/badge/Report_an_Issue-GitHub-red?style=for-the-badge&logo=github)](https://github.com/earthonion/GarlicTransfer/issues/new)

> [!WARNING]
> The old source `https://github.com/jxz4y/GarlicTransfer-iOS/releases/latest/download/sideload-source.json` no longer answers: remove it from SideStore, AltStore or Feather. Then install the IPA from this repository's releases. The app of version 0.4.31 and older looked for its updates in that old repository too: install the next one by hand once, and the updates in the app work again.

### Before you install

- iPhone or iPad running iOS or iPadOS 17 or later.
- PS5 on the same local network via Wi-Fi or Ethernet.
- GarlicSaves account and installation authorization for remote services, or a compatible jailbroken PS5 for local services.
- A signing app such as [SideStore](https://sidestore.io/), [AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore) or [Sideloadly](https://sideloadly.io/).

### Installation

1. Download `GarlicTransfer-iOS-<version>.ipa` from the [latest release](https://github.com/earthonion/GarlicTransfer/releases/latest).
2. Sign and install it using [SideStore](https://sidestore.io/), [AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore), [Sideloadly](https://sideloadly.io/) or another compatible signing method.
3. Open GarlicTransfer and allow Local Network access.

Preserve existing app data when updating to keep saves and settings. AltStore PAL is not supported.

### First-time setup

1. **Connect:** Allow Local Network access, discover your PS5 or enter its IP address, then follow the pairing instructions.
2. **Authorize:** If using remote services, connect [GarlicSaves](https://garlicsaves.com) in Settings → Oracle.
3. **Back up:** Use Download Saves to keep a copy of your original saves.
4. **Process:** Choose decrypt, encrypt or resign in Saves, then start the queue in Activity.
5. **Upload:** Review the target account and title ID, then follow the prompts on your PS5.

> [!IMPORTANT]
> Keep the app open during transfers and back up saves before uploading.

[iOS source and build instructions](ios/README.md)

## Requirements

The downloads carry what they need. On Windows the app uses WebView2, which Windows 11 has and which the setup installs on Windows 10. On Linux the package asks for WebKitGTK 4.1 (Ubuntu 22.04, Debian 12 or newer).

To run the app from its source:

- Node.js 22 or newer and npm.
- [Rust](https://rustup.rs), and the [system packages of Tauri](https://v2.tauri.app/start/prerequisites/).
- Python 3.10 or newer.
- The Python packages in `requirements.txt`.
- A PS5 and PC on the same local network.
- An HTOS worker/API key for the volunteer oracle, or a jailbroken PS5 for a local oracle.
- On Linux, `pkexec`/PolicyKit for the Upload backend to bind TCP ports 1004/1005 and UDP port 1006. Only the backend requests elevation; the window runs as the normal user. On Debian/Ubuntu, the package is `policykit-1`.

## Install

```bash
git clone https://git.etawen.dev/earthonion/GarlicTransfer.git
cd GarlicTransfer
npm install
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
```

Activate the Python environment before starting the app so its `python3` can import `cryptography`:

```bash
. .venv/bin/activate
npm start
```

On Linux, if `pkexec` is missing:

```bash
sudo apt install policykit-1
```

Do not run the whole application as root. Upload will display a PolicyKit authentication prompt when privileged ports are required.

## Configuration

Open **Settings** in the app and choose **Save settings** to create `config.ini`. This file may contain your worker key and is deliberately excluded from git. `config.example.ini` documents the available settings.

**Settings → Language** offers Automatic (system language), English,
简体中文 (Simplified Chinese), and Português (Brasil). Saving a different interface language reloads
the Settings view. If a transfer or editing session is open, finish it and
save settings again to apply the language. Automatic uses the operating
system's preferred languages and falls back to English. See
[the locale directory](src/locales/README.md) to add a translation.

Oracle choices:

- **Volunteer workers:** click **Authorize this installation** in Settings and approve the request with your GarlicSaves account. Each installation receives a separate revocable credential and can access only its own jobs. The server must support `ppr_derive`; the corresponding worker implementation is in garlic-worker 1.1.7 or newer.
- **Local oracle:** disable volunteer workers and enter the jailbroken PS5's IPv4 address. GarlicTransfer deploys `poc/local_worker/garlic-local-worker.elf` through the console's payload listener on port 9021 when needed. The combined helper provides transfer keys on port 9022 and local decrypt, encrypt and resign jobs on port 9023. See [the local worker documentation](poc/local_worker/README.md) for setup.

### Authorize an installation

1. Create an account at [garlicsaves.com/register](https://garlicsaves.com/register), or sign in at [garlicsaves.com/login](https://garlicsaves.com/login).
2. In GarlicTransfer, open **Settings**, keep **Use volunteer workers** enabled, and click **Authorize this installation**.
3. In the browser, check that the code matches the app and approve the request. If the browser asks you to sign in, sign in and reopen the authorization link.
4. Return to GarlicTransfer after the browser confirms approval. The credential is stored locally in `config.ini`, which is excluded from git.

Advanced users can still paste an HTOS worker/API key generated from the server's Contribute page into **Server key**. This is an HTOS worker key, not a Forgejo token or a PSN credential. You do not need to run a worker console yourself to submit jobs to the volunteer oracle.

The profile root defaults to `dt_downloads`. Downloads are separated as:

```text
dt_downloads/<console-host-id>/
  Saves/<user-id>/<PPSA-or-CUSA-title-id>/<encrypted-save-files>
  Transfer-Metadata/
    metadata.db
    manifest.json
    <entry-id>/manifest.json
    generated-metadata.db
    generated-upload-manifest.json
    dt-source.log
  Other Needed Data/
    <entry-id>/<non-save-files>
    Backups/<entry-id>/<editor-backups>
    external-save-<timestamp>/<upload-staging>
```

Save folders contain payloads only. New download manifests are stored separately
under `Transfer-Metadata`. Existing numeric entry folders are still supported
and are not automatically moved. My Saves, Import/Export, the save editor,
uploads, and FTP resolve both layouts. Nested console save directories are
preserved.

Folder lookup is shared by the renderer/main-process helpers and the Python
layout helper. Manifest lookup prefers the organized index and entry, then
the legacy index and entry. Missing index entries fall back to individual
manifests. New downloads always write to the organized layout. Folder-related
functions include short purpose notes.

## Skins and tree layout

Select a skin in the **left sidebar below USER · source saves** for the CMP sidebar, source-user
filter and expandable User → Game → Files trees. The selection saves automatically;
Classic remains available. Tree actions use the existing Garlic transfer and save
workflows. Source filters do not change the selected upload destination.
Tree data uses exact user/title/entry matching and shared indexed adapters.
Selection-only updates keep existing rows. Inventory changes restore scroll,
expanded branches and matching focus, while stale local refreshes are ignored.

Spicy Garlic, Chill Onion, Onion, Green Onion and Evil Onion use one shared
layout. External add-ins contain only `skin.json` and PNG artwork. Click
**Open** in the sidebar, copy in a skin folder, then click **Reload**.
On Windows, external skins live in `%root%/Skins` beside `GarlicTransfer.exe`; on Linux and macOS, in the `Skins` folder of the app's user data.
See [SKINS.md](SKINS.md) for the format and fallback behavior.

## Download saves

1. Start GarlicTransfer and click **Discover consoles**.
2. Select the source console. The verified first browse on 14.22 used a decimal PSN account ID. Enter that ID, or click **Find in PS4 USB backup** to derive it from the USB drive, its `PS4` or `SAVEDATA` folder, or the 16-hex-digit account folder inside `SAVEDATA`. The USB picker has not been live-tested end to end. GarlicTransfer only reads folder names; it does not import or modify the PS4 save. After a successful browse, the per-console `metadata.db` supplies the ID automatically.
   On Windows, **Pair this PS5 once (experimental)** offers a menu-based alternative that has not yet been verified on a live PS5. Start its listener, then open **Settings → System → System Software → Data Transfer** on the PS5 and select **GarlicTransfer Pairing**. The PS5 may say **Can't transfer data**; no save migration starts. If GarlicTransfer confirms pairing, return to the home screen. The captured identifier stays in the app's private user-data folder for this console and firmware. If pairing does not complete, use the account-ID or USB route. Linux and macOS use those routes as well.
3. Click **Browse console saves** while the PS5 is at its home screen; you do not need to open Data Transfer on the PS5 first.
4. If asked, briefly press the console power button until it beeps and release.
5. Select one or more saves and click **Download selected**, or use the per-save Download button.
6. Keep the session open for more selections, or choose **Finish and reboot console**.

The account ID is used to construct the local Data Transfer approval request. It is not a password or PSN login. The app passes it to the Python backend over standard input, rather than placing it in the process command line. Enter it as a decimal string: JavaScript numbers cannot preserve every 64-bit account ID. If `PS4/SAVEDATA` contains several account folders, select the account folder for the same PSN user as the PS5 profile being browsed.

If the PS5 rejects a stored pairing with result `0x11`, it may belong to a different PSN user. Pair this PS5 again on Windows or enter the correct decimal account ID.

Downloaded save folders contain the encrypted containers. Separate manifests under Transfer-Metadata record paths, sizes, SHA-256 hashes, and GFP5 headers.

## Upload saves

1. Download metadata and the save containers first. Upload selections come from the selected console's existing metadata profile.
2. Click **Upload selected saves**.
3. Select one user and one or more downloaded saves.
4. Delete **all selected original saves** on the client console.
5. Confirm in GarlicTransfer and authenticate the backend if prompted.
6. On the console, open **Settings → System → System Software → Data Transfer**, press **Continue**, select **GarlicTransfer**, then **Start transfer**.

The source power signal is sent automatically after one second. If the PS5 asks you to press the **source console** power button during upload, wait for GarlicTransfer to acknowledge it; do not press the destination PS5 power button. This differs from downloading, where you may need to press the physical PS5 power button. Upload generates a filtered metadata database containing one user and only the selected save entries.

## Local saves

Open a file in a decrypted workspace and expand **Ask about this save** to ask the local Ollama model about the selected file. Install and start [Ollama](https://ollama.com/download), then run `ollama pull qwen2.5:3b` once. The assistant runs for any game and uses the file name, game name when available, file size, and up to the first 4 KiB from the saved file. Its answers are read-only and may be limited for compressed or undocumented formats.

For Monster Hunter Wilds PS5, open `data001Slot.bin` and expand **Monster Hunter Wilds inventory** for a searchable list of item names and quantities from the Item Box, Item Pouch, Ammo Pouch, and saved loadouts. The inventory reader works independently of Ollama. The item-name mapping uses data from [RE Engine Save Editor](https://github.com/kvasszn/ree-save-editor).

Click **Browse local saves** to list files downloaded from the selected console profile. **Export** copies a file to a directory of your choice. **Import** replaces the selected local file after a backup confirmation and regenerates its size, SHA-256, GFP5 header, and local manifests for the next upload.

A [macOS / PS5 14.22 field report](docs/macos-ps5-14.22-report.md) records a tested
backend workflow and its validation limits.

## Browser preview

Run `npm run preview` from the repository root and open the [Simplified Chinese preview](http://127.0.0.1:4173/) or [English preview](http://127.0.0.1:4173/?language=en). Only Node.js and npm are needed. The preview uses simulated consoles and saves. It never connects to a PS5, transfers saves or writes to `config.ini`.

Open [Settings](http://127.0.0.1:4173/?language=en&page=settings) or try the [Spicy Garlic skin](http://127.0.0.1:4173/?language=en&skin=cmp). Refresh after editing UI text or styles. The server listens on loopback only. Forward the port for remote development, or choose a different port with `npm run preview -- 4174`. Press `Ctrl+C` to stop.

## Development checks

```bash
npm run check          # ESLint, TypeScript and Clippy
npm test               # Rust, interface, Python and local worker tests
npm run test:node      # one of them: test:rust, test:node, test:python, test:worker
```

A file can be tested alone, after `npm run build:ui -- --dev`: `node --test tests/i18n.test.cjs`.

## Where things are

| Folder | Contents |
| --- | --- |
| `src-tauri/core` | `garlic-core`: everything the app does, without a window (Rust) |
| `src-tauri/src` | The window: start, closing, dialogs, portable exe (Rust) |
| `src` | The interface (TypeScript); `bridge.ts` holds every command it can send |
| `poc` | The Python backend that speaks to the PS5 |
| `data` | Game names and bundled skins |
| `scripts`, `build` | Building and packaging |
| `tests` | Interface tests (`*.test.cjs`) and Python tests (`test_*.py`); the Rust ones are beside the code |

## Building the downloads

```bash
npm run dist                                  # setup, .deb and AppImage, or .dmg
npm run dist:portable                         # the portable exe
node scripts/shrink-packages.mjs              # Linux and macOS: smaller packages
node scripts/release-files.mjs                # dist/release, under the names of the releases
```

First run `python build/bundle_windows_python.py` on Windows or `python3 build/bundle_macos_python.py` on macOS: they prepare the Python that the app carries. `build.bat` does all of it on Windows. From Linux, the Windows files can be made with [cargo-xwin](https://github.com/rust-cross/cargo-xwin): `npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc`.

## Android port

A native Kotlin/Android port lives in [`android/`](android/README.md): a pure-Kotlin
protocol library (`:core`, JVM-tested against an emulated console on loopback) plus a
Jetpack Compose app (`:app`). Upload on Android needs root for the low port bindings
(TCP 1004/1005, UDP 1006) — the app says so and can lower the port floor via `sysctl`
through libsu. Build with `cd android && ./gradlew :app:assembleDebug`.

## Title data

PS4 and PS5 title data is bundled from [andshrew/PlayStation-Titles](https://github.com/andshrew/PlayStation-Titles) under the MIT license. Its license and source notice are in `data/PlayStation-Titles-LICENSE.txt`.
