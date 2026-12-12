# Tape 1.2.1 的 Windows 发行构建

在 Windows x64 上，使用 Node.js 22.13 或更新版本，按锁文件安装依赖并构建便携版。打包工具会核对 Electron 二进制的实际版本和架构。1.2.1 要求 Electron 45.7.0 x64。离线构建可以把 `TAPE_ELECTRON_EXECUTABLE` 设为已核验的 Electron 发行版可执行文件路径。

打包默认使用锁文件中的 resedit 写入 Tape 图标和 Windows 版本信息，也可用 `TAPE_RCEDIT_EXECUTABLE` 指定本机的 rcedit。两种方式都会回读程序的默认图标组和产品名，图标缺失、内容不符或产品名错误时打包失败。

~~~powershell
npm.cmd ci
npm.cmd run verify
npm.cmd run package:windows
~~~

从 [electron-builder 的 NSIS 3.13 发布页](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis%402.0.4) 下载 `nsis-bundle-3.13.tar.gz`。发布验收使用的归档 SHA-256 为 `C18E9AD9684CF4C5BBD7B768CBF1B056D40771D7BD9AE1B513346452DECF89D2`。解压到工具目录后，从仓库根目录运行以下命令，并将第一行改成实际解压路径。

~~~powershell
$nsisBundle = (Resolve-Path -LiteralPath 'D:\TapeBuildTools\nsis-bundle').Path
$nsisWindows = Join-Path $nsisBundle 'windows'
$nsisBin = Join-Path $nsisWindows 'Bin'
New-Item -ItemType Directory -Path $nsisBin -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $nsisWindows 'makensis.exe') -Destination $nsisBin
Copy-Item -LiteralPath (Join-Path $nsisBundle 'elevate.exe') -Destination $nsisWindows
$env:ELECTRON_BUILDER_NSIS_DIR = $nsisWindows
$env:ELECTRON_BUILDER_NSIS_RESOURCES_DIR = $nsisBundle
npm.cmd exec --yes --package=electron-builder@26.18.0 -- electron-builder --config electron-builder.yml --prepackaged dist-release/Tape-win32-x64 --win nsis --x64 --publish never
~~~

构建器通过 `Bin\makensis.exe` 直接执行 Windows 编译器，以保留版本资源参数中的引号。构建阶段还会启动一次临时程序来生成卸载器。生成的安装包位于 `dist-release/installer`。

发行包包含 `Tape-1.2.1-win-x64-setup.exe`、便携 ZIP 和 SHA-256 校验文件。安装范围是当前 Windows 用户。用独立的测试资料目录验收首次启动、升级后的配置与会话、卸载后的数据保留。签名后重新生成校验文件，并从最终安装包完成一次启动验证。

## 本机暂存与更新清单

仅在本地创建安装包和便携包。对安装程序做完最终签名和哈希核对后，执行以下命令，将目录改为当前候选版本的路径。使用已匹配公钥的 Windows 账户。已有密钥的名称与默认值不同时，可用 `-KeyName` 指定，或将本机容器名称单独写到被 Git 忽略的 `.tape/update-key-name.txt`。该文件只存名称。不要将私钥放入项目或重新初始化现有发布密钥。

~~~powershell
& ./scripts/sign-release.ps1 -CheckOnly
& ./scripts/sign-release.ps1 -ReleaseDir ./dist-release/Tape-1.2.1-20261213
~~~

本机 CNG 密钥只用于签署更新清单。Windows 应用和安装程序的发布者身份需要另行配置 Authenticode 证书。正式分发前要确认密钥维护与轮换流程。更换签名公钥需要为旧版客户端安排迁移。

## 发行包中的许可文件

确认安装目录同时包含 Tape 的 `LICENSE-Tape.txt` 和 `NOTICE-Tape.txt`、第三方依赖的 `THIRD-PARTY-NOTICES.txt` 以及 Electron 原有的 `LICENSE` 和 `LICENSES.chromium.html`。从项目源码构建时，包内的 Tape 许可证和声明应与根目录的 `LICENSE`、`NOTICE` 一致。

## 发布确认后

- 仅准备安装程序、便携 ZIP、`SHA256SUMS.txt` 和 `tape-update.json` 四个附件。不得包含验收日志、个人资料、测试工作区、凭据或本地历史。
- 软件更新依赖 `v1.2.1` 标签和可读取的签名清单。私有发布期间请从有权限的 GitHub 账号手动下载升级，匿名更新检查无法获取附件。先核对附件下载、签名、哈希与名称，再验证从已安装版升级并回退。离线验证只覆盖包和检查逻辑。
- `npm.cmd run docs:build` 默认构建本地预览，无下载链接。确认仓库内版本可用后，才将 `TAPE_PUBLISHED_VERSION` 设为和 package.json 一致的版本号重新构建。Pages 工作流仅支持手动触发。
