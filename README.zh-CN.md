<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/capa-sparky-en-dark.png">
  <img src="assets/capa-sparky-en.png" alt="AGY UsageHUD 与 Sparky —— Antigravity 会话活动、上下文与模型配额侧边面板" width="1280">
</picture>

<h1 align="center">AGY UsageHUD</h1>

<p align="center">实时查看 Antigravity 剩余上下文窗口与模型配额。独立侧边面板插件，通过<strong>本地 Sidecar</strong> 实时呈现 Token 用量、真实上下文上限、子代理状态与会话活动。</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows%20%7C%20Ubuntu%20(No%20Root)-supported-0F3D3A?style=flat-square" alt="支持 Windows 与 Ubuntu 无管理员权限部署">
  <img src="https://img.shields.io/badge/UI-EN%20%7C%20%E4%B8%AD%E6%96%87%20%7C%20PT--BR-2560A3?style=flat-square" alt="支持英文、简体中文与巴西葡萄牙语">
  <img src="https://img.shields.io/badge/Node.js-22%2B-161616?style=flat-square" alt="Node.js 22+">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0F3D3A?style=flat-square" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> &nbsp; / &nbsp;
  <a href="#功能演示与特性">功能特性</a> &nbsp; / &nbsp;
  <a href="#文档与帮助">文档</a> &nbsp; · &nbsp;
  <a href="README.md">English</a> &nbsp; · &nbsp;
  <a href="README.pt-BR.md">Português</a>
</p>

---

## 项目简介

在使用 Antigravity 工作时，界面默认不会实时展示当前上下文窗口已消耗多少或还剩多少，往往直到触发上限才发现。UsageHUD 将这些关键指标常驻在会话侧边栏中，并每 5 秒自动刷新一次。

面板直接从 Antigravity 自身的 Language Server 读取 `contextWindowUsage`，展示已用 Token 总量、会话实际有效上限、各分组占用（对话消息、系统提示词、工具定义）、模型配额以及正在运行的子代理及各自上下文占用。吉祥物 **Sparky** 会跟随读文件、搜索、编辑代码、运行终端命令等工具调用实时展示动态反应。

插件由清单文件、生命周期 Hooks、会话交接 Skill（`handoff`）以及本地 Sidecar 组成。Sidecar 进程由 Antigravity 托管，仅监听本地回环地址（`127.0.0.1`），零外部 npm 依赖，也无需额外 API Key。

## 功能演示与特性

<p align="center"><img src="assets/painel.png" alt="UsageHUD 面板：Sparky、子代理、模型配额与上下文" width="420"></p>

- **多语言界面支持**：内置 **English / 简体中文 / Português (BR)** 三语切换，支持根据系统/浏览器语言自动识别，也可在面板右上角一键切换（自动记住选择）；`handoff` Skill 同步支持中、英、葡三语。
- **跨平台支持（含 Ubuntu 无管理员权限部署）**：支持 Windows 及 Ubuntu / Linux，提供免 `sudo` 一键部署脚本（自动发现用户态 Node.js 22+ 或免 root 下载安装到 `~/.local`，并自动适配 XDG 日志路径）。
- **会话活动与吉祥物 Sparky**：19 种与 Antigravity 工具和生命周期事件一一对应的动画状态。
- **实时上下文窗口与分组详情**：直接读取 Language Server 上报的实际有效上限，通过堆叠进度条展示对话消息、系统提示词、工具定义及剩余空间。
- **MCP 工具列表**：读取 `mcp_config.json` 中配置的 MCP 服务器及各工具 Schema 大小（仅读取名称与大小，不暴露 `command`/`env` 敏感信息）。
- **子代理追踪与停止**：显示子代理名称、任务、当前活动与上下文消耗，并支持二次确认停止正在运行的子代理。
- **后台任务**：把应用里 “N tasks running” 的异步命令列出来，显示已运行时间、发起它的模型和思考强度。
- **模型配额监控**：支持 **5 小时** 与 **每周** 配额窗口，主卡片显示当前活跃模型的主窗口，其余窗口收起在详情面板中。
- **原生主题同步**：自动跟随 Antigravity 宿主深浅主题及 CSS 变量。
- **每 5 秒自动刷新**，重启应用后默认空白，不误显历史会话。

## 快速开始

将包含部署脚本的源码目录复制或解压到服务器，用实际运行 Antigravity 的账户在该目录执行以下命令。两个脚本均按用户安装，复用 Node.js 22+，缺少时下载便携版并校验 SHA-256。安装时会检查 Hooks 和本地 Sidecar。

### Ubuntu 服务器

```bash
bash sync.sh --lang zh-CN
```

插件安装到 `~/.gemini/config/plugins/usage-hud`，便携 Node.js 安装到 `~/.local/share/agy-usage-hud/node`。无需 `sudo`。

### Windows 服务器

```powershell
.\sync.bat -Lang zh-CN
```

插件安装到 `%USERPROFILE%\.gemini\config\plugins\usage-hud`，便携 Node.js 安装到 `%LOCALAPPDATA%\agy-usage-hud\node`。无需管理员权限。

| 操作 | Windows | Ubuntu |
| --- | --- | --- |
| 更新并备份旧版 | `.\sync.bat -Backup` | `bash sync.sh --backup` |
| 验证已安装版本 | `.\sync.bat -Check` | `bash sync.sh --check` |
| 使用本地 Node.js 安装包 | `.\sync.bat -NodeZip .\node-win.zip` | `bash sync.sh --node-tarball ./node-linux.tar.xz` |
| 卸载插件 | `.\sync.bat -Uninstall` | `bash sync.sh --uninstall` |
| 查看全部选项 | `.\sync.bat -Help` | `bash sync.sh --help` |

更新时保留已有的 Sidecar 配置。需要离线部署时，提前下载与服务器架构匹配的官方 Node.js 压缩包。[Node.js 下载](https://nodejs.org/en/download) · [Ubuntu 部署指南](docs/UBUNTU_DEPLOY.md)

### 在 Antigravity 中启用

Sidecar 由启用插件的 Antigravity App 启动，HUD 在 App 内打开。若服务器只通过 Remote SSH 提供工作区，请在运行 Antigravity App 的电脑和用户账户下安装插件。[Antigravity Sidecar 文档](https://antigravity.google/docs/sidecars)

1. 打开 Antigravity，进入 **Customizations > Installed** 确认 **AGY - UsageHUD** 已启用。
2. 从 Overview 的 **Extensions** 行或侧边面板标签页打开 **AGY - UsageHUD**（或在对话中点击 [Open UsageHUD](sidecar://usage-hud/usage_hud/ui.html)）。
3. 点击面板右上角的 `EN` / `中文` / `PT` 即可随时切换界面语言。

> **部署后页面没变？** `sync.bat` 只更新磁盘上的插件文件，不会重绘已经打开的 HUD 页面。请关闭 **AGY - UsageHUD** 标签页再重新打开，新页面会向 Sidecar 重新请求 HTML（Sidecar 每次请求都读取 `ui.html`，并返回 `Cache-Control: no-store`）。若仍然是旧界面，请在空闲时完全退出并重启 Antigravity，再打开面板。面板只每 5 秒轮询数据，没有刷新按钮，无需重装插件或改动 `config.json`。涉及 `server.mjs`、Hooks 或清单的更新，必须重启 Antigravity 才能加载新的运行时。

### 定时对话

HUD 底部的 **定时对话** 卡片与上面的模型配额、上下文卡片样式一致：折叠时显示距离下次触发的时长（与模型配额同样式，未开启时显示「未开启」）、触发方式胶囊和上次执行结果，点击卡片展开详细设置。

定时触发与配额重置后触发可以同时启用，也可以添加多个定时卡片；卡片里的修改会立即保存（输入停顿后自动提交，不再需要保存按钮）。

- **定时触发**：每天在指定时区的时间点执行。一张卡片可以填写多个时间，例如 `09:00, 13:00`，也可以继续添加新的定时卡片。
- **配额重置后触发**：可选择 5 小时窗口到期、周额度重置，或两者都选；正常窗口与官方全局重置都会自动触发。

默认**只在用户空闲时触发**：如果最近几分钟内在应用里对话、执行任务，或者在面板上操作，本次触发会跳过并记录为「使用中，已跳过」。可以在「通用设置」里调整空闲判定分钟数，或关闭这个行为。

**定时触发**还要求 5 小时窗口尚未开始：触发时如果 5 小时剩余时间不是满额的 5 小时（窗口已在计时、额度已在消耗），本次会跳过并记录为「额度已在使用」。**配额重置触发**不受此限制，因为它本身就发生在窗口重置的瞬间。这个检查可以在「通用设置」里关闭。

「通用设置」里还可以设置**周额度最低限制**：周额度剩余百分比低于该值时，任何触发都直接跳过并记录为「周额度不足」（`0` 表示不限制）。

部分套餐（PRO/Ultra 等）没有 5 小时限额。插件会从配额数据里检测实际存在的窗口：没有 5 小时窗口时，面板会隐藏「仅在 5 小时倒计时未启动时触发」和触发卡片里的「5 小时」勾选，调度逻辑也不会因为缺少该窗口而报错。

每天的时间使用设置中配置的时区，例如 `Asia/Shanghai`。提示词留空时，插件会随机挑选一条简短的问候语。遇到额度不足时，按设置的等待秒数重试。最多重试次数从首次尝试之后开始计数，设为 0 时只尝试一次。

定时对话在 UsageHUD 关联的项目中新建一条**临时对话**：模型选当前最省额度的 Gemini（`gemini-4-hydrogen-low`，低思考强度；旧版本回退到 `flash_lite`），收到回复后自动从历史里删除。Antigravity 需要保持运行，HUD 可以关闭。首次启用按重置触发时，插件会等待可侦测的配额重置。关闭 Antigravity 期间错过的每日时间点会跳过。[Antigravity Sidecar 文档](https://antigravity.google/docs/sidecars)

## 开发与测试

```bash
npm test          # 指标、集成与定时对话测试（仅依赖 Node.js）
npm run test:ui   # Playwright 界面测试（需要 Chrome 与 sidecar_sdk/preload.js）
```

前三套测试仅依赖 Node.js 22+，CI 会在每次推送与合并请求时运行。两套界面测试需要 Playwright、Chrome 和 Antigravity 安装的 `sidecar_sdk/preload.js`；定时对话界面测试使用 Playwright 的 Chromium，原有界面测试使用 Chrome。

## 文档与帮助

| 主题 | 文档链接 |
| --- | --- |
| Ubuntu 无管理员权限部署指南（中/英） | [docs/UBUNTU_DEPLOY.md](docs/UBUNTU_DEPLOY.md) |
| 安装、更新、集成与架构参考（PT-BR） | [docs/INTEGRACAO.md](docs/INTEGRACAO.md) |
| 插件清单 | [plugin.json](plugin.json) |
| 生命周期 Hooks | [hooks.json](hooks.json) |
| Sidecar 配置 | [sidecars/usage_hud/sidecar.json](sidecars/usage_hud/sidecar.json) |
| Sparky 19 种反应预览 | [sparky/sparky.html](sparky/sparky.html) |
| English README | [README.md](README.md) |
| Português README | [README.pt-BR.md](README.pt-BR.md) |

## 作者与许可

由 [Alison Cruz](https://github.com/ba-lison) · **BALISON** 构建，基于 [MIT 许可证](LICENSE) 发布。第三方字体与声明参见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
