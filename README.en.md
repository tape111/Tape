<p align="center">
  <img src="assets/readme/tape.svg" width="100%" alt="Tape">
</p>

<p align="center">
  <strong>Work with several coding agents in one Windows workspace.</strong><br>
  Trace code in Chat, compare designs in Meeting and delegate tasks in Lead. Follow each task from its first reply to the diff and test results.<br>
  <strong>No Tape account required.</strong> Use an existing local sign-in or choose a separate profile for each engine.
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-setup.exe"><img src="assets/readme/setup-en.svg" width="156" height="38" alt="Download the Windows installer"></a>
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-portable.zip"><img src="assets/readme/portable-en.svg" width="118" height="38" alt="Download the portable ZIP"></a>
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/tag/v1.2.1">v1.2.1 · x64</a> &nbsp;·&nbsp;
  <a href="#engine-support">Engines</a> &nbsp;·&nbsp;
  <a href="#get-started">Get started</a> &nbsp;·&nbsp;
  <a href="docs/guide.en.md">Guide</a> &nbsp;·&nbsp;
  <a href="README.md" lang="zh-CN">中文</a>
</p>

> **Prefer to stay in Codex?** [Tape Plugin](https://github.com/tape111/Tape-Plugin) brings parallel reviews, two-round Council and relay meetings into the current chat without installing the desktop app. [Plugin guide](https://github.com/tape111/Tape-Plugin/blob/main/docs/guide.en.md) · Each private repository requires access.

<p align="center"><sub>Sample project · Select a mode, then click its image for the full size</sub></p>

<details name="tape-screens-en">
  <summary><strong>Chat</strong> &nbsp;·&nbsp; Trace the settings loader</summary>
  <p><a href="assets/screens/chat-en.webp"><img src="assets/screens/chat-en.webp" width="100%" alt="Chat shows the settings loader, changed files and test results"></a></p>
</details>

<details name="tape-screens-en">
  <summary><strong>Meeting</strong> &nbsp;·&nbsp; Compare two approaches</summary>
  <p><a href="assets/screens/meeting-en.webp"><img src="assets/screens/meeting-en.webp" width="100%" alt="Three engines compare migration options in Meeting and the host records their decision"></a></p>
</details>

<details name="tape-screens-en" open>
  <summary><strong>Lead</strong> &nbsp;·&nbsp; Follow six worker tracks</summary>
  <p><a href="assets/screens/lead-en.webp"><img src="assets/screens/lead-en.webp" width="100%" alt="Lead displays the main track and six worker tracks with their engines, tasks and status"></a></p>
</details>

<p align="center"><a href="assets/readme/modes-en.webp">View the animated walkthrough</a></p>

## Engine support

| Engine | Status | Setup notes |
| --- | --- | --- |
| Codex | **Supported** | Resume the main thread or use temporary threads for every turn. |
| Antigravity | **Supported** | Select a model and reasoning effort, then check quota by model group. |
| DeepSeek Harness | **Supported** | Reuse the official desktop client’s sign-in. Tape stores its sessions separately. |
| OpenCode | **Supported** | Use configured providers with OpenCode 2.x from 2.4 onward and ACP session deletion. |
| Claude Code | **Verification pending** | Listed as Claude Agent. Live inference, approvals and history import still need verification. |

[Compare versions and connection options](docs/guide.en.md#connect-an-engine). Providers determine model access, quotas and pricing.

## Get started

1. **Open a project.** Run the Windows x64 installer above or extract the entire portable ZIP and open `Tape.exe`. Both editions use the same local profile by default.
2. **Connect one engine.** New installations default to your local account. Detect and enable a client you already use. You can skip history import. After an upgrade, change the connection under **Settings → Engines & accounts → Connection mode**.
3. **Try a read-only request in Chat.** Confirm the workspace in the header, keep **Ask when needed** and send this request.

> Find the project’s entry point and test command. Show the file paths and the evidence for each. Leave files unchanged and do not run commands yet.

The Windows installer is unsigned. [SHA-256 checksums](https://github.com/tape111/Tape/releases/download/v1.2.1/SHA256SUMS.txt) · [Installation and removal](docs/UNINSTALL.txt)

## From a question to a change

Suppose you need to change the settings format without losing anyone’s preferences. Use one mode on its own or send the meeting minutes to a Lead draft.

| Mode | Try asking | What to check |
| --- | --- | --- |
| Chat | Which branch runs at startup if the settings file has no version number? | Follow file references to verify the loader’s behavior. |
| Meeting | Should we migrate on startup or on first save? What happens if a write is interrupted? | Gather independent opinions and follow up on disagreements. Meetings are read-only. |
| Lead | Split compatibility, rollback and tests into separate tasks. Cross-review once the build passes. | The lead schedules dependencies. Inspect diffs and test results on each track and retry failed tasks individually. |

[Tracks and retries](docs/guide.en.md#tracks-and-retries) · [Permissions and approvals](docs/guide.en.md#permissions-and-approvals)

## Accounts and project data

**Open a project and read local conversations without signing in.** Tape can reuse a local client’s authorization for online models. If the client needs access, follow the provider’s sign-in or API key setup.

- **Choose how to keep history.** A resumed Codex thread can appear in native history. Temporary threads use limited context from Tape. You can also choose an [isolated Tape profile](docs/guide.en.md#connect-an-engine) per engine.
- **Check who participates.** Providers may receive prompts, code, attachments and tool output even during read-only tasks. Review the engines involved before meetings, delegation or AI review.
- **Protect local data.** `%APPDATA%\Tape` can contain tokens and conversations. Uninstalling keeps these files. Keep this directory private. [Data and privacy](docs/privacy.md#data-and-privacy)
- **Review approvals.** Some workspace operations run automatically. When a request appears, check the files, command and working directory.

<details>
<summary><strong>Run from source, test and preview the site</strong></summary>

Install Git and Node.js 22.13 or later on Windows. Open PowerShell in the repository root.

```powershell
npm.cmd ci
npm.cmd start
```

- `npm.cmd run dev` starts the development environment.
- `npm.cmd run verify` runs type checks, builds and tests.
- `npm.cmd run docs:preview` previews the bilingual site and guides at `http://127.0.0.1:4182/`.
- `npm.cmd run docs:build` builds the local site in `dist-pages`.

[Engines and orchestration](src/core) · [Desktop UI](src/renderer) · [Windows release notes (中文)](docs/windows-release.md)

</details>

## Contributing

Small, reproducible improvements are welcome. For [bug reports](https://github.com/tape111/Tape/issues), include your Windows version, the engines involved and steps to reproduce. Remove sensitive details. Report security concerns privately following [SECURITY.md](SECURITY.md).

Tape’s original source is licensed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) for attribution. Third-party components and external services have their own licenses and terms.
