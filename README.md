<p align="center">
  <img src="assets/readme/tape.svg" width="100%" alt="Tape">
</p>

<p align="center">
  <strong>在一个 Windows 工作区里，用多个编程助手完成同一个项目。</strong><br>
  直聊查代码，开会比较方案，统筹分派任务。每条轨道都能查看进度、改动和测试结果。<br>
  <strong>无需注册或登录 Tape。</strong> 可沿用本机客户端的授权，或为单个引擎选择独立环境。
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-setup.exe"><img src="assets/readme/setup-zh.svg" width="156" height="38" alt="下载 Windows 安装版"></a>
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-portable.zip"><img src="assets/readme/portable-zh.svg" width="118" height="38" alt="下载便携版 ZIP"></a>
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/tag/v1.2.1">v1.2.1 · x64</a> &nbsp;·&nbsp;
  <a href="#引擎适配">引擎适配</a> &nbsp;·&nbsp;
  <a href="#第一次使用">快速开始</a> &nbsp;·&nbsp;
  <a href="docs/guide.md">使用手册</a> &nbsp;·&nbsp;
  <a href="README.en.md" lang="en">English</a>
</p>

> **想直接在 Codex 里协作？** [Tape Plugin](https://github.com/tape111/Tape-Plugin) 在当前对话里提供并行分工、两轮议会和接力会议，无需安装桌面版。[插件手册](https://github.com/tape111/Tape-Plugin/blob/main/docs/guide.md) · 两个项目均需相应的 GitHub 访问权限。

<p align="center"><sub>实机示例 · 点击模式切换，点击图片查看原图</sub></p>

<details name="tape-screens-zh">
  <summary><strong>直聊</strong> &nbsp;·&nbsp; 追踪旧配置的读取逻辑</summary>
  <p><a href="assets/screens/chat-zh.webp"><img src="assets/screens/chat-zh.webp" width="100%" alt="直聊中核对配置读取逻辑、文件差异和测试回执"></a></p>
</details>

<details name="tape-screens-zh">
  <summary><strong>会议</strong> &nbsp;·&nbsp; 比较两种迁移方案</summary>
  <p><a href="assets/screens/meeting-zh.webp"><img src="assets/screens/meeting-zh.webp" width="100%" alt="会议中的三个引擎讨论何时迁移，由主持人整理纪要"></a></p>
</details>

<details name="tape-screens-zh" open>
  <summary><strong>统筹</strong> &nbsp;·&nbsp; 查看六条子任务轨道</summary>
  <p><a href="assets/screens/lead-zh.webp"><img src="assets/screens/lead-zh.webp" width="100%" alt="统筹主轨和两行三列子轨，分别显示模型、任务与执行状态"></a></p>
</details>

<p align="center"><a href="assets/readme/modes-zh.webp">查看三种模式的轮播演示</a></p>

## 引擎适配

| 引擎 | 状态 | 接入提示 |
| --- | --- | --- |
| Codex | **已适配** | 主对话可续接原生上下文，也可选择全部临时线程。 |
| Antigravity | **已适配** | 可从客户端选择模型和推理强度，按模型组查看额度。 |
| DeepSeek Harness | **已适配** | 可复用官方桌面版的授权，Tape 的会话另存。 |
| OpenCode | **已适配** | 接入已配置的模型服务，使用支持 ACP 会话删除的 2.x 版本（2.4 起）。 |
| Claude Code | **待验证** | 在界面中显示为 Claude Agent。真实账号的推理、审批与历史导入仍待验证。 |

[查看各引擎的版本要求和接入步骤](docs/guide.md#连接引擎与登录) · 具体模型、额度和费用由服务商决定。

## 第一次使用

1. **选项目。** 运行上方的 Windows x64 安装包，或完整解压便携版后打开 `Tape.exe`。两种方式默认共用本机资料。
2. **接入一个引擎。** 新安装默认选择「本机账号」。在向导里检测并启用已授权的客户端，历史导入可以跳过。升级用户可在 **设置 → 引擎与账户 → 接入方式** 中更改选择。
3. **试一次只读直聊。** 确认顶部工作区，保留「要审批」，试着发送下面这条请求。

> 找出项目的启动入口和测试命令，列出文件路径和判断依据。先不修改文件，也不执行命令。

安装程序尚未使用 Windows 代码签名证书。[SHA-256 校验值](https://github.com/tape111/Tape/releases/download/v1.2.1/SHA256SUMS.txt) · [安装与卸载](docs/UNINSTALL.txt)

## 从查问题到交付

假设要升级配置格式，又要保留老用户的偏好。你可以只用其中一种模式，也可以把会议纪要带进统筹草稿。

| 模式 | 试着这样问 | 接下来关注什么 |
| --- | --- | --- |
| 直聊 | 旧配置没有版本号，启动时会走哪个分支？ | 沿回答里的文件路径核对加载逻辑。 |
| 会议 | 启动时迁移，还是首次保存时迁移？如果写到一半断电呢？ | 先让成员独立盲评，围绕分歧追问。会议只读。 |
| 统筹 | 分别处理兼容读取、回滚和测试。构建通过后再交叉评审。 | 主代理按依赖派发。打开子轨查看差异和测试结果，失败的任务可单独重试。 |

[查看轨道与重试](docs/guide.md#轨道与失败重试) · [了解权限和审批](docs/guide.md#权限审批与执行)

## 账号与项目数据

**打开项目和查看本地对话无需登录。** 使用在线模型时，Tape 可沿用本机客户端已有的授权。若客户端尚未授权，请按服务商要求登录或配置密钥。

- **选择历史记录方式。** 本机 Codex 的「主线程续接」可能在原生历史里留下主对话。「全部临时」由 Tape 补充有限前文。其他引擎也可单独选用 [Tape 独立环境](docs/guide.md#连接引擎与登录)。
- **确认参与者。** 即使只读，问题、代码、附件或工具输出仍可能发给参与任务的服务商。会议、委派和 AI 审核前请核对引擎。
- **保护本机资料。** `%APPDATA%\Tape` 可能包含令牌和对话，卸载会保留这些资料。请勿上传该目录。[数据与隐私](docs/privacy.md)
- **核对审批范围。** 部分工作区操作可自动执行。收到请求时，先检查文件、命令和工作目录。

<details>
<summary><strong>从源码运行、测试和预览网站</strong></summary>

在 Windows 上准备 Git 和 Node.js 22.13 或更高版本。在仓库根目录打开 PowerShell。

```powershell
npm.cmd ci
npm.cmd start
```

- `npm.cmd run dev` 启动开发环境。
- `npm.cmd run verify` 运行类型检查、构建和测试。
- `npm.cmd run docs:preview` 在 `http://127.0.0.1:4182/` 预览双语网站和手册。
- `npm.cmd run docs:build` 生成本地网站到 `dist-pages`。

[引擎与调度](src/core) · [桌面界面](src/renderer) · [Windows 发布说明](docs/windows-release.md)

</details>

## 参与项目

欢迎提交可复现的 [Issue](https://github.com/tape111/Tape/issues) 或小范围改进。请注明 Windows 版本、涉及的引擎和验证步骤，并移除敏感信息。安全问题请按[安全说明](SECURITY.md)私下报告。

Tape 自有源码采用 [Apache-2.0](LICENSE) 许可，归属说明见 [NOTICE](NOTICE)。第三方组件与外部服务适用各自的许可和条款。
