# Ubuntu Non-Root Deployment Guide / Ubuntu 无管理员权限部署指南

Deploy **AGY UsageHUD** on Ubuntu without `sudo`. By default, the plugin and portable Node.js are installed under `$HOME`.

在 Ubuntu 上无需 `sudo`，插件和便携 Node.js 默认安装到当前用户的 `$HOME`。

---

## Quick Start / 快速开始

```bash
bash sync.sh --lang zh-CN
```

Run from the extracted source directory as the account running the Antigravity App. Open **Customizations > Installed** in the App and enable **AGY - UsageHUD**.

请在解压后的源码目录中使用运行 Antigravity App 的账号执行命令。安装后在 App 的 **Customizations > Installed** 启用 **AGY - UsageHUD**。

---

## How Non-Root Deployment Works / 无管理员权限部署原理

1. **Zero-sudo Node.js 22+ Resolution & Bootstrap**
   - The script automatically searches for an existing Node.js `>= 22` binary in:
     - `--node-bin` / `$NODE_BIN`
     - Current `$PATH`
     - `~/.local/share/agy-usage-hud/node/bin/node` and `~/.local/bin/node`
     - User-space version managers: `nvm`, `fnm`, `volta`, `mise`, `asdf`, `conda` / `mamba`
   - If none is found, the script downloads the latest Node.js 22 LTS Linux archive for `x64` or `arm64`, checks its SHA-256 checksum, and installs `bin/node` under `~/.local/share/agy-usage-hud/node`. Use `NODE_VERSION` to select a specific release.

2. **GUI-Safe Absolute Node Path Pinning**
   - On Ubuntu desktops, GUI-launched applications (such as Antigravity) often run with a minimal `PATH` (`/usr/bin:/bin`) and do not load `~/.bashrc` or `nvm`.
   - `deploy-ubuntu.sh` automatically patches the **deployed copy** of `sidecars/usage_hud/sidecar.json` and `hooks.json` in `~/.gemini/config/plugins/usage-hud` to point directly to the resolved user-space `node` binary path, leaving your git working tree untouched.
   - Pass `--use-path-node` if you explicitly want to keep bare `node`.

3. **Linux XDG & Remote SSH Language Server Log Auto-Discovery**
   - `server.mjs` automatically searches Linux XDG desktop directories and Remote SSH Hub Server directories for `language_server.log` / `ls-*.log` (sorted by most recently modified):
     - `$ANTIGRAVITY_LS_LOG` (custom override)
     - `$ANTIGRAVITY_APP_DATA_DIR/logs/language_server.log`
     - `~/.antigravity-hub-server/data/ls-*.log` (Antigravity Remote SSH server)
     - `~/.antigravity-server/data/ls-*.log`
     - `$XDG_CONFIG_HOME/Antigravity/logs/language_server.log` (default `~/.config/Antigravity/logs/language_server.log`)
     - `~/.config/antigravity/logs/language_server.log`
     - `~/.local/state/Antigravity/logs/language_server.log`
     - `~/.local/share/Antigravity/logs/language_server.log`
     - `~/.gemini/antigravity/logs/language_server.log`
     - Depth-1 session subdirectories inside the above folders.

4. **Built-in Smoke Verification**
   - By default, the installer verifies the staged plugin before replacing the installed copy:
     - Deployed `hook-collector.mjs` contracts (`PreToolUse` → `{"decision":"allow"}`, `Stop` → `{"decision":"stop"}`)
     - Live loopback boot of deployed `server.mjs` serving `/ui.html`, `/api/stats`, and `/api/activity` in English and Chinese (`HTTP 200`).

---

## Common Scenarios / 常见场景

### Mirror Acceleration (China / Restricted Networks) / 国内镜像加速

```bash
NODE_MIRROR=https://npmmirror.com/mirrors/node bash sync.sh --lang zh-CN
```

### Offline / Air-Gapped Ubuntu Machine / 离线环境部署

Download a trusted official Node.js 22+ Linux archive for your machine's architecture, transfer it to the Ubuntu host, and pass its local path:

```bash
bash sync.sh --node-tarball ~/node-linux-x64.tar.xz --lang zh-CN
```

### Use a Specific User-Space Node Binary / 指定已有 Node 路径

```bash
bash sync.sh --node-bin "$HOME/.local/bin/node" --lang en
```

### Backup Existing Installation Before Updating / 更新前自动备份

```bash
bash sync.sh --backup
```

### Diagnostics & Health Check Only / 仅执行环境诊断与自检

```bash
bash sync.sh --check
```

### Uninstall / 卸载

```bash
# Remove plugin only / 仅卸载插件
bash sync.sh --uninstall

# Remove plugin and user-space Node installed by this script / 同时清理脚本安装的用户态 Node
bash sync.sh --uninstall --purge-node
```

---

## Clipboard Support for `handoff` Skill on Ubuntu

`scripts/copy-handoff.mjs` automatically detects available clipboard tools on Ubuntu without requiring root:
- Wayland: `wl-copy`
- X11: `xclip` or `xsel`
- Headless / SSH / minimal Ubuntu without clipboard binaries: degrades gracefully and saves `handoff.md` in the Artifacts panel without erroring.

---

## Troubleshooting / 常见问题排查

- **Antigravity Language Server not detected (`context.source` stays `transcript`)**:
  - Check where your Antigravity build writes `language_server.log` and optionally set `ANTIGRAVITY_LS_LOG=/path/to/language_server.log` or `ANTIGRAVITY_LS_ADDRESS=http://127.0.0.1:<port>`.
- **Subagent list is empty**:
  - Verify that the deployed Node.js can import `node:sqlite` and that `$HOME/.gemini/antigravity/conversation_summaries.db` exists.
- **UI still shows old version after update**:
  - Close and reopen the **AGY - UsageHUD** tab in Antigravity, or restart Antigravity once idle.
