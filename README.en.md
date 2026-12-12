# Tape 1.0.0

[简体中文](README.md) · English · [Apache-2.0](LICENSE) · [Data and privacy](docs/privacy.md)

**A Windows workbench for multiple coding engines.** Use Chat for a focused task, Lead to delegate work, and Meeting to compare approaches. Connect Antigravity, Codex, DeepSeek Harness, or OpenCode. The Claude Agent integration is available, with real-account end-to-end verification pending.

[Full user guide](docs/guide.en.md) · [中文使用手册](docs/guide.md)

![Tape on Windows, showing the lead and six worker tracks with sample data.](assets/screens/lead-en.webp)

## Install on Windows

When available, download and run `Tape-1.0.0-win-x64-setup.exe` from [GitHub Releases](https://github.com/tape111/Tape/releases) and open Tape from the desktop shortcut. For the portable build, extract the archive and run `Tape.exe`. On first launch, detect your engines and choose the chats you want to import.

### Uninstall

Quit Tape from the system tray. For a setup installation, use **Windows Settings → Apps → Installed apps** or run `Uninstall Tape.exe` in the install folder. For a portable build, remove the extracted directory after checking it for personal files. Both methods keep the default chat data and workspaces. See [Uninstall and data](docs/UNINSTALL.txt).

## Run from source

Install Git, Node.js 22.13 or later, and at least one supported engine on Windows. Open PowerShell in the source directory.

~~~powershell
npm.cmd ci
npm.cmd start
~~~

Open **Settings → Engines & accounts**. Detect and enable your engines, then select **Sign in to Tape**. Select a project folder and try a read-only request in Chat.

## Common tasks

| To do this | Use |
| --- | --- |
| Investigate a problem or make a focused change | Chat |
| Split implementation, testing, and read-only review | Lead and its run tracks |
| Compare approaches before making a decision | Meeting, with mentions and quotes |
| Verify edits and builds | Approval requests, receipts, edited files, and Git diff |
| Continue work from another client | Import a local copy in Settings |

Tape gives each engine a separate runtime profile and keeps project memory in app data. The guide explains approvals, steering a turn, importing history, context, schedules, and troubleshooting.

## Contributing

Small, reproducible changes are welcome. Run the verification command below and note the engines and Windows versions you tested. For ordinary bugs, include steps and sanitized errors in [Issues](https://github.com/tape111/Tape/issues). Keep authorization links, keys, conversations and unredacted logs private. For security concerns, see [SECURITY.md](SECURITY.md).

Tape’s original source is available under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution. Third-party components retain their own licenses. External engines have separate terms and may charge for usage.

## Preview the project site

~~~powershell
npm.cmd run docs:preview
~~~

Open the [local project site](http://127.0.0.1:4182/). `npm.cmd run docs:build` writes the bilingual site, guide, and public images to `dist-pages`. The default build is a local preview. Pages deployment requires manually dispatching the workflow.

## Develop and verify

~~~powershell
npm.cmd run dev
npm.cmd run verify
~~~

Tape uses Electron, React, and TypeScript. See [src/core](src/core) for orchestration and adapters, and [src/renderer](src/renderer) for the desktop UI.
