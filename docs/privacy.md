# 数据与隐私

**Tape 1.2.1 数据说明**。请在处理私人或公司项目之前确认允许使用的引擎、插件和服务。

## 保存在这台电脑上的内容

Tape 默认在 `%APPDATA%\Tape\hub-data` 保存工作区设置、复制的对话、审批记录、任务和日志。各引擎的独立资料可能含授权信息。生成或编辑的文件保存在你选定的工作区或执行时指定的路径。更换工作区不会删除原来的文件。

## 使用 Tape 需要登录吗？

**不需要。** 无需注册或登录 Tape 即可选择项目、查看本地对话。选择「本机账号」可沿用本机客户端已有的授权，无需在 Tape 里再次登录。若在线模型尚未授权，请按服务商要求登录或配置 API 密钥。

## 登录后如何保护账户

- 请在相应服务商的授权页或受信任的客户端完成登录，核对域名和账户。请勿把密码、验证码、授权链接或 API 密钥粘贴到对话里。
- 新安装默认使用本机账号，沿用对应 CLI 的登录环境。客户端可能读取原有配置、插件和项目规则，也可能写入历史、缓存或刷新登录。换号、退出和额度变化可能影响两边。Tape 不复制授权文件来切换环境。
- 1.2.1 的[本机会话策略](guide.md#连接引擎与登录)按引擎区分。Codex 关闭原生记忆读写。新安装默认续接直聊和统筹主线程，可能在原生历史中可见。选「全部临时」可避免新增这些记录。两档都在 Tape 保存对话，切换不会删除旧记录。标准 DSH 和 Anti 的运行记录进入 Tape 目录。OpenCode 完成后清理本轮会话，点击停止、超时或退出可能留下记录。旧历史、缓存、项目规则、服务商的云端记录不在清理范围。
- 旧版升级默认保留 Tape 独立环境。引擎资料在 `%APPDATA%\Tape\hub-data\engine-profiles` 下，Claude 使用同级的 `claude-managed`。Codex 和 Antigravity 在独立环境中使用文件保存登录凭据。部分引擎还会读取环境变量中的 API 密钥。共用密钥仍可能共用额度。请勿上传或随意同步资料目录。
- 保存接入方式会解绑该引擎的旧线程。聊天、附件和项目记忆仍在 Tape 中，继续工作时可能作为上下文发送给新账号。
- 只读和操作审批限制的是工具能执行的操作。在线模型仍可能接收完成任务所需的内容。处理敏感项目时，先确认所有参与方都有权接收这些内容，包括统筹中记住的子代理和 AI 审核引擎。
- 更换设备或怀疑授权泄露时，请到服务商的账户页面撤销相关会话或授权，停用并更换可能泄露的密钥。清理本地历史无法代替这些操作。

## 什么时候会连接外部服务

- 登录、模型列表、额度查询和推理会联系相应服务。提问、附件、选中的上下文、工具输出和代码片段可能发送给相关提供商。每个参会模型、子任务和 AI 审核引擎都应在使用前确认。
- 启用外部工具、Bot、计划任务或网络操作后，它们可能按你的配置访问外部服务。请核对接收范围。
- 手动检查或开启自动软件更新会访问 GitHub 下载版本清单和安装包。自动更新默认关闭。反馈按钮打开仓库页面，Tape 不会自动提交诊断包。

## 保管、清理和反馈

可以在设置中查看数据目录。清理前请结束运行中的任务、退出 Tape 并单独备份项目和应用数据。归档会话仍保留本地记录，删除本机副本不会清理第三方的记录。请在各服务管理授权和远端历史。导出诊断后，分享前仍需自行检查路径、日志、代码和凭据。
<!-- en -->
# Data and privacy

This guide describes Tape 1.2.1. Check which providers and integrations your project permits before working with private material.

## Local storage

Tape stores settings, copied conversations, approvals, tasks and logs under `%APPDATA%\Tape\hub-data` by default. Separate engine profiles can contain credentials. Generated and edited files remain in the workspace or the path used during execution. Switching workspaces leaves existing files in place.

## Do I need to sign in to Tape?

**No.** You can choose a project and read local chats without a Tape account. **Local account** lets you use your local client’s existing authorization without signing in again. If you need access to an online model, follow the provider’s instructions to sign in or configure an API key.

## Protecting a connected account

- Use the provider’s authorization page or a trusted client. Verify the domain and account. Keep passwords, verification codes, authorization links and API keys out of chats.
- New installs use local accounts by default. The CLI may read existing configuration, plugins and project rules. It can update history, caches and sign-in state. Changing accounts, signing out or using quota can affect both clients. Tape switches profiles without copying credential files.
- See [local session handling](guide.en.md#connect-an-engine). Native Codex memory is disabled. Fresh installs resume Chat and Lead main threads, which can appear in Codex history. Choose Temporary only to avoid creating those records. Tape keeps the chat in either mode. Switching leaves existing records intact. Stock DSH and Anti store sessions in Tape. OpenCode removes its new session on completion. Stopping a task, a timeout or shutdown can leave records. Existing history, caches, project instructions and provider-side records are outside the cleanup scope.
- Upgrades keep the isolated Tape profiles under `%APPDATA%\Tape\hub-data\engine-profiles` by default. Claude uses the adjacent `claude-managed` directory. Isolated Codex and Antigravity profiles use file-based credential storage. Some engines can also use API keys from environment variables. A shared key may share quota. Keep profile directories out of shared archives and synced folders.
- Changing connection mode detaches that engine’s old threads. Tape keeps chats, attachments and project memory. Continuing work may send this context to the new account.
- Read-only access and approvals limit tool actions. Online models can still receive task context. Before working with sensitive material, check every participant, including saved Lead subagents and the AI reviewer.
- When changing devices or if credentials may have leaked, revoke affected sessions or authorizations with the provider. Disable and replace exposed keys. Clearing local history leaves these authorizations in place.

## External connections

- Signing in, checking models and quotas, and running inference can contact providers. Prompts, attachments, selected context, tool output and code may reach each participating engine, worker or AI reviewer.
- Tools, bots, schedules and network actions can contact services you configure. Review the destinations before enabling them.
- Manual or opt-in automatic update checks contact GitHub for release metadata and installers. Automatic updates start off. Reporting an issue opens the repository. Tape does not upload diagnostic bundles automatically.

## Retention and feedback

Find the data directory in Settings. Finish running tasks, exit Tape and back up the app data and project separately before cleanup. Archived chats remain on disk. Removing a local copy leaves provider records in place. Manage remote history and authorizations with each provider. Check paths, logs, code and credentials before sharing an export.
