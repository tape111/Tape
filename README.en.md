<p align="center">
  <img src="assets/readme/tape.svg" width="100%" alt="Tape">
</p>

<p align="center">
  <strong>Work with multiple AI coding assistants in one project.</strong><br>
  Already signed in to your local client? <strong>No Tape account or second sign-in needed.</strong><br>
  <a href="docs/guide.en.md#connect-an-engine">Use a local account or choose an isolated profile per engine</a>
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-setup.exe"><img src="assets/readme/setup-en.svg" width="156" height="38" alt="Download the Windows installer"></a>
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-portable.zip"><img src="assets/readme/portable-en.svg" width="118" height="38" alt="Download the portable ZIP"></a>
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/tag/v1.2.1">v1.2.1 · x64</a> &nbsp;·&nbsp;
  <a href="docs/guide.en.md">Guide</a> &nbsp;·&nbsp;
  <a href="README.md" lang="zh-CN">中文</a>
</p>

> **Staying in Codex?** [Tape Plugin](https://github.com/tape111/Tape-Plugin) adds Lead, Council and Meeting tracks in your current chat. [Plugin guide](https://github.com/tape111/Tape-Plugin/blob/main/docs/guide.en.md) · Private access required.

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

## Three ways to work

Imagine changing the settings format without losing anyone’s preferences. Trace the existing loader, ask several models to weigh the options, then hand the decision to a lead agent. You can also use each mode on its own.

### Chat · Trace a bug

> Which branch runs at startup if the settings file lacks a version number?

Pick one engine and follow the file references. Ask for a change in the same conversation, then inspect the diff and test output.

### Meeting · Compare approaches

> Should we migrate on startup or on first save? What happens if a write is interrupted?

Collect independent answers, then use `@` to question a participant. Meetings are read-only. Send the minutes to a Lead draft and check the scope before you start.

### Lead · Delegate and verify

> Split compatibility, edge cases, tests and rollback into separate tasks. Cross-review once the build passes.

The lead schedules tasks by dependency. Workers can use the lead’s engine or another one. Save model and reasoning choices for this conversation or override them for a single run. Inspect the evidence on each track and retry a failed task on its own.

## Get started

1. **Install Tape and pick a project.** Choose the [Windows x64 installer](https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-setup.exe) or extract the entire [portable ZIP](https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-portable.zip) and run `Tape.exe`. Both editions use the same local profile by default.
2. **Use your existing sign-in.** Detect and enable one engine in setup. Fresh installs default to your local account. You can skip history import. To switch after an upgrade, go to **Settings → Engines & accounts → Connection mode**, select **Local account (recommended)**, save and click **Check connection**.
3. **Start with a read-only request in Chat.** Check the workspace in the header, keep **Ask when needed** and try the prompt below.

> Find this project’s entry point and test command. Give me file paths and evidence. Leave files unchanged and do not run commands yet.

Tape connects to **Codex, Antigravity, DeepSeek Harness (DSH) and OpenCode**. **Claude Agent is integrated, with real-account verification still pending for inference, approvals and history import.** Models, quotas and fees depend on your provider and account. [Connection requirements](docs/guide.en.md#connect-an-engine)

The Windows installer is unsigned. [SHA-256 checksums](https://github.com/tape111/Tape/releases/download/v1.2.1/SHA256SUMS.txt) · [Installation and removal](docs/UNINSTALL.txt)

## Accounts and project data

**You can use Tape without signing in.** Open a project and read local chats without a Tape account.

For model requests, you can use an existing client authorization. If Codex CLI already works, for example, choose **Local account (recommended)** to continue without signing in again or copying keys. If you need access to an online model, your provider may require a sign-in or an API key. [Connection steps](docs/guide.en.md#connect-an-engine)

- **Local storage.** With a local Codex account, choose [Resume main thread or Temporary only](docs/guide.en.md#connect-an-engine). A resumed thread can appear in Codex history. Temporary threads rely on limited context from Tape. Settings, caches and quota may still be shared. Choose an isolated Tape profile to keep them separate. `%APPDATA%\Tape` can contain sign-in tokens and conversations. Keep it private. Uninstalling preserves this data and your workspaces. [Data and privacy](docs/privacy.md#data-and-privacy)
- **Online requests.** Prompts, attachments, code snippets and tool output may reach participating providers. Read-only mode still sends context. Check which engines are involved before a meeting, delegation or AI review.
- **Approvals.** Start with **Ask when needed**. Some workspace operations can run automatically. When a request appears, check the proposed files, command and working directory. [Permissions and approvals](docs/guide.en.md#permissions-and-approvals)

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
