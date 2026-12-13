# Tape user guide

Tape 1.2.1 for Windows x64. **You can use Tape without signing in.** Close the setup guide to choose a project and read local chats. Connect an engine when you want to use a model.

> **Staying in Codex?** [Tape Plugin](https://github.com/tape111/Tape-Plugin) adds Lead, Council and Meeting tracks in your current chat. [Plugin guide](https://github.com/tape111/Tape-Plugin/blob/main/docs/guide.en.md) · Private access required.

## First launch

1. Run `Tape-1.2.1-win-x64-setup.exe` and open the desktop shortcut. For a portable build, extract the whole ZIP and run `Tape.exe`.
2. Choose the root of a test project without sensitive data. Confirm the workspace name in the header.
3. Detect local engines and enable a client you already use. Skip history import for now. If no model is available, check the connection mode below.
4. Choose **Chat** and a model, keep **Ask when needed** and send this request.

> Read this project and locate its entry point and verification command. Include paths and evidence. Do not run commands yet.

Check the files against the answer before asking for an edit. If your project or sign-in changes after restarting, check the Windows account and data directory. Reopen setup under **Settings → Appearance & notifications → Setup guide**.

Quit Tape from the system tray before uninstalling. In **Windows Settings → Apps → Installed apps**, select Tape and uninstall it, or use `Uninstall Tape.exe` in the install folder. For the portable edition, remove the extracted folder after quitting. The default profile in `%APPDATA%\Tape` and separate project workspaces remain on disk. See `UNINSTALL.txt` in the app folder.

## Connect an engine

**Supported** · Codex, Antigravity, DeepSeek Harness and OpenCode. **Verification pending** · Claude Code appears as Claude Agent in Tape. The table below covers local accounts, isolated profiles and version requirements.

**How do I skip a second sign-in?** For example, check that Codex CLI works under the same Windows user. A browser session alone may leave the CLI signed out.

1. Open **Settings → Engines & accounts**, select Codex and enable it.
2. Under **Connection mode**, choose **Local account (recommended)**. If you changed anything, click **Save settings**, then **Check connection**.
3. In Chat, select an available model and try the read-only request above. You can skip copying tokens and importing old chats.

**If the check fails**, confirm the local session is valid, the provider is configured and the account can use the model. Authorize the client if needed and check again. Online models still use your provider’s permissions, quota and billing.

**To keep profiles separate**, select **Isolated Tape profile** for that engine, save and authorize it as shown below. Fresh installs default to local accounts. Upgrades retain existing isolated profiles. You can mix modes across the five engines. Resetting settings preserves these choices. Settings, credentials, caches and quota may still be shared.

**Choose how local Codex chats continue.** Go to **Settings → Engines & accounts → Codex → Local account → Codex session mode**. The setup guide offers the same choice.

- **Resume main thread** is the default on a fresh install. Chat and the Lead coordinator can reuse native context across restarts. Main threads may appear in Codex history. Use this for long tasks.
- **Temporary only** starts a new temporary thread each turn. Tape keeps your messages and passes selected context forward. Pin essential constraints in longer chats. An upgrade without a saved preference starts here so it will not silently create persistent threads.
- Both options keep collaborators temporary and disable native Codex memory for these calls. Neither guarantees a cache hit or identical latency. Finish tasks, approvals and sign-ins before saving. Switching detaches previous threads and keeps both histories. Returning to Resume main thread can pass recent Tape messages to the next persistent thread. Start a fresh Tape chat if the earlier messages are sensitive.

| Engine | Local account | Isolated Tape profile |
| --- | --- | --- |
| Codex | Reuses CLI sign-in with the session mode above. Tape checks that required temporary threads are temporary before sending work. | Sign in through Tape with a separate `CODEX_HOME`. Both modes use the same approval policy and Windows command executor. |
| Antigravity | Uses a separate process per session and a Tape directory. It can reuse system keyring sign-in. File-only authentication may need reauthorization. | Sign in through Tape. Paste any authorization code into its authorization window. Both modes require CLI 1.5.16 or a later 1.x release. |
| DeepSeek Harness | Stock desktop DSH reuses login and saves sessions in Tape. Custom CLIs and patches control their own storage. | Use the Tape sign-in page and a separate `DSH_HOME`. Both modes need the app and its bundled CLI. |
| OpenCode | Shares the provider database. ACP session deletion is required. Only the new session is removed on completion. It may be visible during a run and remain after Stop, timeout, shutdown or a crash. Use an isolated profile for sensitive projects. | Connect a provider in Tape with its own database. Both modes require OpenCode 2.4 or a later 2.x release. Verify the model after checking ACP. |
| Claude Code (Claude Agent) · Verification pending | Uses Claude Code sign-in with session persistence and auto memory off. Tape omits `ANTHROPIC_API_KEY`. | Uses `ANTHROPIC_API_KEY` and a separate profile. Both modes need 2.1.286 or a later 2.x release. Real-account inference and approvals remain unverified. |

Finish running tasks, approvals and sign-in before switching. Saving detaches old threads for that engine and preserves other engines’ threads. Tape keeps conversations and imported copies. Continuing a chat may send earlier context to the new account. For sensitive work or a change of account inside the client, start a new chat and check project memory and attachments.

The engine picker shows enabled engines along with choices already in use by the current conversation. Models, reasoning options, quotas, and availability depend on the engine and account.

For OpenCode providers using environment variables, add the allowed variable names under **Engines & accounts → OpenCode → Runtime and client paths**. For example, enter `OPENAI_API_KEY`. Leave the field blank when using only the selected profile’s provider sign-in.

A credential check does not verify model access or quota. Send a real request to verify the model. Check the account in your browser before authorizing. Keep codes, tokens and keys out of chats.

## Import selected chats

Start with a single chat. Discovery lists candidates. Confirming the import copies the selected history.

1. Open **Settings → Engines & accounts → Find existing chats**.
2. Search by title or workspace, filter by client, and include archived chats when needed. Select all visible matches, or pick chats individually, then preview the destination. Use the current workspace or each chat’s original workspace.
3. Confirm the destinations and choose **Import selected**. OpenCode import includes committed history from an active database. Tape asks you to retry if it cannot obtain a consistent copy while writes are in progress.

**Check the selected total.** Changing the query preserves existing selections, even outside the current results. Use **Clear selection** to reset all picks before a new search. Multiple chats require a second confirmation. Check the workspace, title and last message after import.

## Models and quotas

Tape checks enabled engines on startup, every five minutes while visible, on return after a minute, and when a quota window expires. Use the refresh icon beside Quotas for an immediate check. Select an engine row for the source, last sample time, remaining percentages and reset times.

Search by name or ID in the model menu, for example `astra6.3`. Antigravity groups reasoning levels under one model. Check the source beside the count. A cached or built-in list may omit recent models. On Windows, automatic Codex discovery compares the installed Store app's CLI with the managed local CLI. To pin a version, turn discovery off and choose its executable. Tape keeps its own conversation history.

- Codex and Antigravity use client data first. The sidebar shows the lowest remaining percentage in the Codex or Gemini group. Expand the row to see other groups. The 5h and 7d labels identify five-hour and weekly windows. Stale samples are estimates only. Expired samples disappear until refreshed.
- DeepSeek uses an API key for model and balance queries. Without a key, Tape falls back to local history and built-in model options. Local usage and cache hits reflect activity in Tape.
- OpenCode reads the client catalog. Claude uses a built-in list in local mode and can query the API in isolated mode. Check balances in your provider account. Listed models may be unavailable to your account.
- In Settings → Engines & accounts, check the installed version. Supported standalone CLIs can run their own updater manually or once daily while Tape is idle. Automatic updates are off by default. Enabling them or running a manual update requires confirmation and can affect other apps using the CLI. Update bundled and custom installations through the original installer.

## Chat · Trace a bug

For a settings migration, trace startup first. Next, supply a legacy example, define the files the agent can edit and request a test. Check the file list and test results before proceeding.

- Use the workspace picker to switch projects. Use the sidebar to find a conversation, and `Ctrl+F` to search within the current conversation, including older messages and subtasks.
- Use `+` to attach files or folders, or paste an image. Add a sentence explaining the parts of the attachment you want the agent to read. A selected diff can also be added from the Git changes panel.
- **Queue** sends the follow-up after the current task succeeds. **Guide this turn** sends new guidance to an active track that supports it. When the active track has no live guidance option, Tape can offer **Stop and continue**.
- Export the current transcript as Markdown from the conversation menu. To explore an alternative from an earlier point, duplicate the conversation or edit and resend an earlier user message.

## Meeting · Decide

Choose participants and their models in Meeting settings. Ask a concrete question, such as whether to migrate on startup or on first save. Ask the host to record evidence, risks and assumptions.

Meeting participants and review tracks operate read-only. Hand an agreed conclusion to Lead to implement it. Historical Council conversations remain available under the same workspace.

- Use **Relay** to check evidence and trade-offs in order. Set 1–4 rounds. The host opens and the other members follow the order in Meeting setup. A multi-round discussion can end early when every member passes. Mention a member with `@` for a targeted follow-up.
- Use **Independent** to collect separate answers, one per participant. Use **Free discussion** when members should be able to call on one another. Its limit counts individual turns.
- Continue the discussion, write minutes for the current topic, or send the minutes and later replies to a Lead draft. Use **New topic** to keep separate discussions in the same conversation.

Review scope and acceptance criteria in the Lead draft before sending.

## Lead · Delegate

1. Choose a lead, rounds and delegation limit. To allow six workers, set a limit of at least six. The lead decides the actual breakdown.
2. Choose worker models and reasoning. Use the same model as the lead or a different reviewer. Assign each file to one writer.
3. Specify dependencies. Build after the reader and tests are ready. Assign edits to a scoped task. Review tracks are read-only.
4. Compare the lead’s conclusion with worker receipts. Wait for the build to finish before accepting the result.

**Reading task results**　Reported means the worker supplied an answer. Blocked and Partial mean an objective was missed, so dependent tasks are skipped. Open the track to check tool receipts, including empty listings, missing files and successful retries.

Queued tracks show capacity in use. Change **Maximum concurrency** under the engine’s **Runtime and client paths** settings. New profiles and reset settings allow up to four simultaneous tasks per engine. Each engine has its own limit. Upgrades preserve saved limits.

Use **Track grid** to follow several workers together. The main track remains separate, and each worker card shows its engine, model, and status. A wide workbench arranges six workers in two rows of three. Select a card to focus on its output and return to the grid when finished.

## Tracks and retries

Open **View tracks** on a delegated turn or **Run tracks** on the composer strip. The main track reports the lead's progress. Each worker track has its own engine, status, and output. A worker waiting on dependencies or a concurrency slot may remain queued.

| Status | What to look for |
| --- | --- |
| Working or Queued | The track has started, or it is waiting for a slot or dependency. |
| Needs approval | Open the request and inspect its command, file changes, or requested access. Independent tracks can continue. |
| Done or New result | Open the conversation and review its output, artifacts, and receipts. |
| Failed, Rate limited, or Stopped | Inspect the track and the final tool output before retrying. |

OpenCode uses a cyan scanning line, and Claude Agent uses a warm orange pulse. Icons and status labels remain visible with the system's reduced-motion preference enabled.

Choose **Retry** after a failure to continue in the current chat and retain the failure record. Subtask and meeting retries also stay in their current chat. Use **New chat** or **Duplicate** when you want a separate chat.

Choose an AI review engine and model for each task from the composer’s permissions menu. To retry one track with a different engine, choose **Configure and retry this task** on that track.

Under **Lead → Subagents**, choose each engine’s model and reasoning effort where supported. A task keeps the selection it had when you sent or queued it.

- **Remember for chat** is on by default. Changes survive switching the main model, switching chats and restarting Tape. New chats start with each engine’s defaults.
- **This task only** starts with your saved choices. Sending or queuing the task restores the saved settings. Switching back before sending discards temporary changes.
- **Reset to defaults** clears all subagent overrides in the selected scope. In **This task only**, it applies engine defaults to just that task.

**Example**　The build starts after implementation and reports a missing package. Inspect its working directory and the missing dependency. Check network and write permissions before installing anything. Retry the build and check whether the dependent review ran.

## Permissions and approvals

**Ask when needed** is the default. Routine workspace edits and recognized local builds and checks can run directly. You review actions outside those bounds. **Review for me** lets AI review eligible proposals and routes higher-risk or unavailable reviews to you. **Full access** lets Tape use your current OS account's file, terminal, and network permissions. You can grant it in Chat or Lead by saying “I approve all your actions. Please continue.” This releases pending requests in the current chat and lasts while Tape is running. You can switch back to Ask when needed at any time.

- **File proposals.** Inspect the diff and choose the files to approve. Use the worktree diff and the receipt to verify the applied changes.
- **Commands.** Check the full command, working directory, shell, write scopes, and network setting. Installing dependencies and building can require different permissions.
- **Remembering approvals.** Eligible requests offer scoped reuse for matching files or commands. Changed operations or scopes require review. Native tools, elevated requests, and high-risk requests can require individual approval.
- **Receipts.** An approval gives permission to try the operation. Read the receipt on the originating message for execution status, the exit code, and affected files.

Use **Settings → Permissions & approvals** to inspect the approval history and remove workspace rules.

Requests from background chats are counted beside the owning chat in the sidebar. Switch to that chat to open its approval card. Engines with in-turn receipts can continue verification or recovery after execution. Older conversations can show recorded results when no follow-up was recorded.

For a nonzero exit, ask the model to identify the failing stage, fix it and rerun the original check. Read back files already created. If a receipt is missing, verify the state before repeating any action with side effects.

## Results and diffs

Recognized images and websites appear as result cards. Open images in a larger viewer, and open a website card as a local preview or live URL. Expand **Edited files** to inspect source changes. Commands and outputs remain available in the action log or execution receipt.

In the Git changes panel, choose **All**, **Staged**, or **Unstaged**. All shows the net change against the last commit. If staged and unstaged changes cancel each other out, check the individual views. Read old and new line numbers, jump between hunks, copy a diff, or attach it to a draft. Reverting a file discards both its staged and unstaged changes.

## Developer tools

Open **Developer tools** in the chat title bar or press Ctrl and the backtick key. Each chat has a separate terminal, local preview and run history. Chats in the same directory share files.

- **Runs** shows commands, exit codes, decisions and the original reply. Account checks do not run inference. Credentials and listed models do not guarantee availability. After a direct or lead task fails, review the checkpoint and choose an engine and model. Resuming calls the model in this chat with fresh on-request approvals. Check external effects separately.
- **Git** works at a repository root. Create a branch, stage files and commit. In Git changes, click a line number to add a comment to the draft. Select a hunk with the arrows to stage, unstage or discard it. Discard modifies the file. For mixed changes, select the staged or unstaged view first.
- **Isolated worktrees** start a new chat and branch at HEAD. Preview the merge in the original chat. Fast-forward the branch or import selected files. Review overlaps manually. Resolve uncommitted and ignored files and detach active schedules before removing a merged tree. The branch is retained.
- **GitHub** uses your GitHub origin and local Git credentials for pushes. Complete PR creation on GitHub. Public PRs, checks and review comments are fetched on demand.
- **Terminal** runs PowerShell as your local user. Manual input bypasses agent approvals. The shell continues when you switch tabs until stopped or Tape quits.
- **Browser** accepts loopback URLs with a port. Start the local server, open its page, check text by CSS selector, click a unique target, review console warnings and errors or copy the screenshot.

## Context and handoff

Tape continues with its own engine threads. An upgrade preserves copied conversations and rebuilds future context from the Tape transcript. When switching engines, relevant turns, pinned decisions, workspace memory, and attachments can carry forward. Compaction saves a concise checkpoint for long chats. Restate critical requirements in the current prompt when switching engines or starting a fresh context.

Use workspace memory for stable project conventions, such as test locations, and pinned context for requirements specific to the conversation. Store credentials and long logs in the project's designated storage.

Use **Settings → Appearance & notifications** for chat text size, compact layout, reduced motion and window shortcuts. Save to retain preferences across restarts.

## Schedules and bots

- **Scheduled tasks.** Choose **Tasks → New schedule**, then enter a workspace, engine, schedule, prompt, and approval policy. Check the first run in its history. The Windows tray option can keep Tape running in the background when the window closes.
- **Extensions.** Manage Skills, MCP, and Tape plugins from Extensions. MCP sync writes to isolated Codex, Antigravity, and DeepSeek Harness profiles only. In local mode, manage extensions in the original client. Inspect the command and source before enabling an external service.
- **Bots.** Set up two-way Telegram control or notifications through Feishu or a webhook. Telegram requires a Bot Token and allowed chat IDs. Test the connection before sending tasks or handling approvals.

**Automations → Run history** keeps 30 attempts. A pending approval keeps the run active. If the workspace or chat disappears, edit the path or choose to start a new results chat.

## Updates and rollback

**Private releases only.** Use a GitHub account with repository access to download updates from the Tape Releases tab. Verify the SHA-256 checksum before installing. The built-in anonymous check may report an unavailable manifest.

Open **Settings → Diagnostics & data → Updates & feedback** for Tape itself. Engine client updates and model refresh are separate.

1. Choose **Check for updates**. Without an accessible release you may see an unavailable manifest.
2. Installed builds offer **Download and verify**. Both a recovery installer for the current version and the new installer must be available. Daily idle checks and downloads are opt-in.
3. Save work and finish tasks, approvals and terminals before confirming **Install update**. Tape checks the manifest signature and file hash. The private installer has no Windows publisher signature.
4. A verified previous installer enables rollback. This changes the app version only. Back up conversations and projects separately. For portable builds extract to a new folder.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The engine is missing from detection | Check its executable, version and enable switch. Check the sign-in for the selected connection mode. |
| OpenCode connects but a model is unavailable | With a local account, check the provider and available models in OpenCode. With an isolated profile, connect the provider in Tape. Check the connection again and confirm the full model ID. |
| An engine hits its limit | Check the model or account quota. Continue with another engine in the same Tape conversation or wait for recovery. |
| An approved build fails | Open its receipt and read the exit code. Check the working directory, dependencies, write scope, network restrictions, and command executor. |
| A result card is missing | Review the output path, workspace, and execution status. Cards appear for recognized artifacts. |
| Native history is missing | Confirm the history is local to the current Windows user and has been written to disk. Refresh the list and inspect diagnostics. |
| Astra 6.3 missing | Search for `astra6.3`. Check the engine, client version, catalog source and account access, then refresh. |
| Approval followed by a log only | Expand the receipt. Check the exit code, edited files and last model reply. Ask for analysis in the same chat. |
| File check blocked | Check the workspace and the track permissions. Try one supported read operation at a time before changing access. |

For a report, export diagnostics under **Diagnostics & data**. Check paths, chats and logs before choosing what to share.

## Shortcuts and backups

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` | New chat |
| `Ctrl+K` | Command palette, including Git diff, chat switching, and export |
| `Ctrl+F` | Find in the current chat |
| `Enter` / `Shift+Enter` | Send / new line |
| `Esc` | Close the current popup, drawer, or search box |

Tape's default application directory is `%APPDATA%\Tape\hub-data`. It contains chats, approval history, tasks, and logs, with separate runtime data for each engine. Handle backups as material that may contain conversations and credentials. From **Settings → Diagnostics & data**, open the log folder or export a redacted diagnostic bundle. Review the material before sharing it.

To test with an isolated portable profile, use the argument below. Keep the same path to return to this profile.

~~~powershell
.\Tape.exe --user-data-dir="D:\Tape-Test"
~~~
