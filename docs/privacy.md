# 数据与隐私

**Tape 1.0.0 数据说明**。请在处理私人或公司项目之前确认允许使用的引擎、插件和服务。

## 保存在这台电脑上的内容

Tape 默认在 `%APPDATA%\Tape\hub-data` 保存工作区设置、复制的对话、审批记录、任务和日志。各引擎的独立资料可能含授权信息。生成或编辑的文件保存在你选定的工作区或执行时指定的路径。更换工作区不会删除原来的文件。

## 登录后如何保护账户

- 请在相应服务商的授权页或受信任的客户端完成登录，核对域名和账户。请勿把密码、验证码、授权链接或 API 密钥粘贴到对话里。
- Tape 默认把各引擎的资料分开放在 `%APPDATA%\Tape\hub-data\engine-profiles` 下。Codex 和 Antigravity 使用文件保存登录凭据。部分引擎还会读取环境变量中的 API 密钥。目录分开可以减少客户端之间的干扰，能读取这些文件的用户或程序仍可能取得登录凭据。不要公开、上传或随意同步这个目录。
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

This guide describes Tape 1.0.0. Check which providers and integrations your project permits before working with private material.

## Local storage

Tape stores settings, copied conversations, approvals, tasks and logs under `%APPDATA%\Tape\hub-data` by default. Separate engine profiles can contain credentials. Generated and edited files remain in the workspace or the path used during execution. Switching workspaces leaves existing files in place.

## Protecting a connected account

- Use the provider’s authorization page or a trusted client. Verify the domain and account. Keep passwords, verification codes, authorization links and API keys out of chats.
- Engine profiles are separate by default under `%APPDATA%\Tape\hub-data\engine-profiles`. Codex and Antigravity use file-based credential storage. Some engines can also read API keys from environment variables. Separate profiles reduce interference between clients. Other users or processes with access to those files may still obtain credentials. Keep this directory out of shared archives and synced folders.
- Read-only access and approvals limit tool actions. Online models can still receive task context. Before working with sensitive material, check every participant, including saved Lead subagents and the AI reviewer.
- When changing devices or if credentials may have leaked, revoke affected sessions or authorizations with the provider. Disable and replace exposed keys. Clearing local history leaves these authorizations in place.

## External connections

- Signing in, checking models and quotas, and running inference can contact providers. Prompts, attachments, selected context, tool output and code may reach each participating engine, worker or AI reviewer.
- Tools, bots, schedules and network actions can contact services you configure. Review the destinations before enabling them.
- Manual or opt-in automatic update checks contact GitHub for release metadata and installers. Automatic updates start off. Reporting an issue opens the repository. Tape does not upload diagnostic bundles automatically.

## Retention and feedback

Find the data directory in Settings. Finish running tasks, exit Tape and back up the app data and project separately before cleanup. Archived chats remain on disk. Removing a local copy leaves provider records in place. Manage remote history and authorizations with each provider. Check paths, logs, code and credentials before sharing an export.
