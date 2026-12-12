# Tape 1.0.0

简体中文 · [English](README.en.md) · [Apache-2.0](LICENSE) · [数据与隐私](docs/privacy.md)

**一个面向 Windows 的多引擎编码工作台。** 用直聊完成单项任务，用统筹分派实现与评审，用会议比较方案并收敛结论。Antigravity、Codex、DeepSeek Harness 和 OpenCode 可接入。Claude Agent 已有接入入口，真实账户下的端到端验证待完成。

[详细使用手册](docs/guide.md) · [English user guide](docs/guide.en.md) · [Windows 发布说明](docs/windows-release.md)

![Tape 的统筹界面。主代理单独显示，六个子任务按两行三列排列。实机截图使用示例数据。](assets/screens/lead-zh.webp)

## Windows 安装

如已在 [GitHub Releases](https://github.com/tape111/Tape/releases) 发布，可下载并运行 `Tape-1.0.0-win-x64-setup.exe`，从桌面快捷方式打开 Tape。使用便携版时，解压后运行 `Tape.exe`。首次打开可按引导检测引擎并选择要导入的会话。

### 卸载

先从系统托盘退出 Tape。安装版可在 Windows 的 **设置 → 应用 → 已安装的应用** 中卸载，也可运行安装目录中的 `Uninstall Tape.exe`。便携版只需移除解压目录。两种方式都默认保留对话和工作区。详见 [卸载与资料说明](docs/UNINSTALL.txt)。

## 从源码启动

准备 Windows、Git、Node.js 22.13 或更新版本，以及至少一个受支持的引擎。在源码目录打开 PowerShell。

~~~powershell
npm.cmd ci
npm.cmd start
~~~

打开 **设置 → 引擎与账户**，检测并启用所需客户端，再使用 **在 Tape 登录**。选好项目目录后，先用直聊发一条只读请求。

## 常用操作

| 我想要 | 入口 |
| --- | --- |
| 让一个引擎定位问题或改一处文件 | 直聊 |
| 并行安排实现、验证和只读评审 | 统筹 · 运行轨道 |
| 先比较技术路线 | 会议，可使用 `@` 点名并引用回复 |
| 检查改动和构建结果 | 审批卡、执行回执、已编辑文件和 Git Diff |
| 接续其他客户端的工作 | 设置中的已有对话导入，以 Tape 副本继续 |

Tape 为各引擎使用独立的运行数据目录，项目记忆保存在应用数据中。手册包含审批复用、途中引导、历史导入、上下文、定时任务和运行诊断。

## 参与开发

欢迎提交小范围、可复现的改进。提交前请运行下方的验证命令，并说明实际验证过的引擎和 Windows 版本。反馈普通问题时，请将复现步骤和已脱敏的错误信息写进 [Issues](https://github.com/tape111/Tape/issues)。请勿公开登录链接、密钥、会话或完整日志。安全问题请参阅 [安全说明](SECURITY.md)。

Tape 自有源码采用 [Apache License 2.0](LICENSE)，归属说明见 [NOTICE](NOTICE)。第三方组件保留各自的许可证。使用外部引擎仍需遵守对应服务条款，模型调用可能产生费用。

## 预览项目网页

~~~powershell
npm.cmd run docs:preview
~~~

在本机打开 [Tape 主页](http://127.0.0.1:4182/)。`npm.cmd run docs:build` 会把双语主页、手册与公开图片构建到 `dist-pages`。默认构建本地预览，使用本地资源。只有手动触发 Pages 工作流才会部署。发布操作见 [Windows 发布说明](docs/windows-release.md)。

## 开发与检查

~~~powershell
npm.cmd run dev
npm.cmd run verify
~~~

桌面端使用 Electron、React 和 TypeScript。调度和引擎适配位于 [src/core](src/core)，桌面界面位于 [src/renderer](src/renderer)。
