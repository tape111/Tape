<p align="center">
  <img src="assets/readme/tape.svg" width="100%" alt="Tape">
</p>

<p align="center">
  <strong>让多个 AI 编程助手在同一个项目里协作。</strong><br>
  已在本机客户端登录？<strong>无需注册 Tape 账号，也不用重复登录。</strong><br>
  <a href="docs/guide.md#连接引擎与登录">沿用本机账号</a> &nbsp;·&nbsp; <a href="docs/guide.md#连接引擎与登录">为指定引擎使用独立环境</a>
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-setup.exe"><img src="assets/readme/setup-zh.svg" width="156" height="38" alt="下载 Windows 安装版"></a>
  <a href="https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-portable.zip"><img src="assets/readme/portable-zh.svg" width="118" height="38" alt="下载便携版 ZIP"></a>
</p>

<p align="center">
  <a href="https://github.com/tape111/Tape/releases/tag/v1.2.1">v1.2.1 · x64</a> &nbsp;·&nbsp;
  <a href="docs/guide.md">使用手册</a> &nbsp;·&nbsp;
  <a href="README.en.md" lang="en">English</a>
</p>

> **想直接在 Codex 里协作？** [Tape Plugin 独立插件](https://github.com/tape111/Tape-Plugin) 在当前对话里提供分工、议会和接力会议轨道。[插件手册](https://github.com/tape111/Tape-Plugin/blob/main/docs/guide.md) · 需仓库访问权限。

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

## 一个项目，三种工作方式

升级设置文件时，怎样保留老用户的偏好？你可以先用一个模型查清现状，再邀请其他模型讨论，最后分工实现。每种模式也能单独使用。

### 直聊 · 找到问题

> 旧配置没有版本号，启动时会走哪个分支？

选一个引擎，沿回答里的文件路径核对读取逻辑。需要修改时，在同一条对话里继续，展开文件差异和测试回执。

### 会议 · 比较方案

> 启动时迁移，还是首次保存时迁移？如果写到一半断电呢？

让几个模型先独立盲评，再用 `@` 追问有分歧的成员。会议只读。达成共识后，把纪要带入统筹草稿，确认范围再发送。

### 统筹 · 并行交付

> 分开处理兼容读取、边界检查、测试和回滚。构建通过后再交叉评审。

主代理按依赖派发任务。子代理可以沿用主代理的引擎，也能换用其他引擎。模型和思考强度可以随对话保存，或只改这一次。点开子轨查看执行细节，失败时可以单独重试。

## 第一次使用

1. **安装后选项目。** 推荐 [Windows x64 安装版](https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-setup.exe)。使用[便携版](https://github.com/tape111/Tape/releases/download/v1.2.1/Tape-1.2.1-win-x64-portable.zip)时，完整解压后运行 `Tape.exe`。两个版本默认共用本机资料。
2. **直接用已登录的客户端。** 在向导中检测并启用一个引擎。新安装默认选「本机账号」，可跳过历史导入。升级后若要改用本机账号，打开 **设置 → 引擎与账户 → 接入方式**，选择 **本机账号（推荐）**，保存后点 **检测连接**。
3. **用直聊做一次只读检查。** 确认顶部工作区，保留「要审批」，复制下面这段话。

> 找出这个项目的启动入口和测试命令，给出对应的文件路径和判断依据。先不改文件，也不执行命令。

支持接入 **Codex、Antigravity、DeepSeek Harness（DSH）和 OpenCode**。**Claude Agent 已接入，真实账户下的推理、审批和历史导入仍待验证。** 可选模型、额度和费用取决于各服务商及你的账户。[查看接入要求](docs/guide.md#连接引擎与登录)

安装程序尚未使用 Windows 代码签名证书。[文件校验值](https://github.com/tape111/Tape/releases/download/v1.2.1/SHA256SUMS.txt) · [安装与卸载说明](docs/UNINSTALL.txt)

## 账户与项目数据

**使用 Tape 无需注册或登录。** 打开后就能选择项目、查看本地对话。

要让模型回答问题，可以直接沿用本机客户端的授权。例如，Codex CLI 已经能正常对话，选择「本机账号（推荐）」就能接着用，无需再次登录或复制密钥。若在线模型尚未授权，请按服务商要求登录或配置 API 密钥。[查看接入步骤](docs/guide.md#连接引擎与登录)

- **本机资料。** 本机 Codex 可选[主线程续接或全部临时](docs/guide.md#连接引擎与登录)。续接主线程可能出现在原生历史里，临时线程依靠 Tape 补充有限的前文。本机账号仍可能共用配置、缓存和额度。需要分开保存时选择 Tape 独立环境。`%APPDATA%\Tape` 可能含登录令牌和对话，请勿上传或分享。卸载会保留这些资料和工作区。[数据与隐私](docs/privacy.md)
- **在线调用。** 问题、附件、代码片段和工具输出可能发送给参与任务的服务商。只读限制文件改动，模型仍会收到上下文。开会、派发子任务或使用 AI 审核前，请核对参与的引擎。
- **审批范围。** 首次试用建议保留「要审批」。部分工作区操作可以直接执行。遇到审批请求时，先核对文件范围、命令和工作目录。[了解权限与审批](docs/guide.md#权限审批与执行)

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
