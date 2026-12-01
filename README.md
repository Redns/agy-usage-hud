<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/capa-sparky-en-dark.png">
  <img src="assets/capa-sparky-en.png" alt="AGY UsageHUD with Sparky — session activity, context and model quota in Antigravity" width="1280">
</picture>

<h1 align="center">AGY UsageHUD</h1>

<p align="center">Know how much context and quota you have left in Antigravity. An independent plugin with a side panel for token usage, the real context window, subagents and session activity, served by a <strong>local sidecar</strong>.</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows%20%7C%20Ubuntu%20(No%20Root)-supported-0F3D3A?style=flat-square" alt="Windows and Ubuntu non-root supported">
  <img src="https://img.shields.io/badge/UI-EN%20%7C%20%E4%B8%AD%E6%96%87%20%7C%20PT--BR-2560A3?style=flat-square" alt="English, Chinese, and Portuguese UI">
  <img src="https://img.shields.io/badge/Node.js-22%2B-161616?style=flat-square" alt="Node.js 22+">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-0F3D3A?style=flat-square" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#getting-started">Get started</a> &nbsp; / &nbsp;
  <a href="#demo-and-features">See features</a> &nbsp; / &nbsp;
  <a href="#documentation-and-help">Documentation</a> &nbsp; · &nbsp;
  <a href="README.zh-CN.md">中文</a> &nbsp; · &nbsp;
  <a href="README.pt-BR.md">Português</a>
</p>

---

## About the project

Antigravity does not show, while you work, how much of the context window you have already used or how much is left. You find out the limit when you hit it. UsageHUD puts that information beside the session and refreshes it every 5 seconds.

The panel reads `contextWindowUsage` from the app's own Language Server and shows the total used, the session's effective limit, the token groups (messages, system prompt and tools), the model quota and the running subagents, each with its own context. **Sparky**, a star mascot with eyes, follows activities such as reading files, searching, editing and using the terminal.

The plugin bundles a manifest, hooks, a handoff skill and a sidecar. Antigravity manages the sidecar process; it runs an HTTP server on loopback and serves the panel page. It is a local integration with the app, with no publication in the official marketplace.

The interface supports **English**, **Simplified Chinese (简体中文)**, and **Brazilian Portuguese (Português)** with automatic locale detection and an in-panel `EN / 中文 / PT` switcher. Both **Windows** and **Ubuntu / Linux (non-root, no `sudo`)** deployments are supported. The integration may need adjustments when Antigravity changes its formats or interfaces.

## Demo and features

<p align="center"><img src="assets/painel.png" alt="UsageHUD panel with Sparky, subagents, model quota and context" width="420"></p>

Screenshot of the interface with fictional data, in the Legacy Dark theme. It does not represent a real session or quota.

- Multi-language interface (**English**, **Simplified Chinese**, and **Brazilian Portuguese**) with auto-detection and a one-click header switcher; the `handoff` skill also adapts to all three languages.
- Non-root Ubuntu / Linux deployment (`./sync.sh` / `./scripts/deploy-ubuntu.sh`) with zero `sudo`, user-space Node.js 22+ bootstrap, and XDG Language Server log discovery.
- Session activity with a mascot and reactions to tools.
- Session title identical to the Antigravity sidebar, with model and project.
- Context and the effective limit read from the Language Server, with a per-group breakdown and a colored bar.
- Configured MCP tools, grouped by server, with each schema size.
- Subagent tracking with the Overview tab name, task, activity and each one's context.
- Background tasks: every async `run_command` the app counts as "N tasks running", with elapsed time, the model that launched it and its thinking level.
- Stop a running subagent from the panel, with two-click confirmation, like the "Stop Subagent" button in the Overview tab.
- Model quota with the **5-hour** and **weekly** windows; the card shows the active model's main window (5h for Gemini/Argon, weekly for Claude/GPT), with the other windows in a collapsible detail.
- Colors, border and radius from the active Antigravity theme: the panel switches themes with the app and has no selector of its own.
- Automatic refresh every 5 seconds, with no reload button.
- Empty panel after restarting the app: yesterday's conversation does not appear before the first message of this run.

The HUD runs in the **Antigravity App** on Windows. Sidecars only exist in the app, so the panel does not work in the IDE or the CLI; those surfaces have other data sources and are not covered by this version.

Data availability depends on Antigravity. The title and the subagent tree come from the app's `conversation_summaries.db`; each subagent name is the `Role` of the `invoke_subagent` call; the context comes from the conversation's `transcript.jsonl`. The context total, the effective limit and the token groups come from the Language Server's `contextWindowUsage`. In the 2026-11-14 test, Gemini 4 Hydrogen showed **an effective limit of 256k** with 141.1k used (55%), not 1M. Without a Language Server response, the panel shows only the tokens and invents no limit. The quota comes from the Language Server's `RetrieveUserQuotaSummary`, which exposes the 5-hour and weekly windows per group; the panel shows the active model's group and never falls back to another model's quota. Stop uses the Language Server's `CancelCascadeInvocation` RPC, the same path as the Overview tab. It does not replace the official account usage information.

### Context details

The Context card opens a breakdown with the stacked bar and the groups Antigravity exposes: **Messages**, **System prompt** and **Tools**, plus **Free**. The **MCP tools** button opens the servers configured in `mcp_config.json` (not necessarily the ones mounted in this session) and each one's tools. The host reports the Tools total but does not split tokens per tool; each schema size appears in KB.

<figure>
  <img src="assets/contexto.png" alt="Context breakdown in UsageHUD: 141.1k of 256k, a bar with Messages, System prompt, Tools and Free, and the MCP tool list" width="420">
  <figcaption><sub>Same demo data; the breakdown opens on the Context card and the MCP tools open on a second level.</sub></figcaption>
</figure>

### Native theme

The panel reads the variables Antigravity sends to the sidecar in the `theme-change` event (`--background`, `--foreground`, `--card`, `--card-border`, `--border`, `--primary`, `--secondary`, `--muted-foreground`, `--chart-1` to `--chart-6`, among others) and follows the app's theme changes. Outside the host, or when a variable is missing, the Legacy Dark and Default Light values extracted from the app renderer on 2026-11-14 apply:

| Token | Legacy Dark | Default Light | Use in the panel |
| --- | --- | --- | --- |
| `--background` | `#101010` | `#FFFFFF` | Background |
| `--card` | `#191919` | `#FFFFFF` | Cards |
| `--card-border` | `#222222` | `rgb(10 10 12 / 0.12)` | Card border |
| `--foreground` | `#CCCCCC` | `#0A0A0C` | Text |
| `--muted-foreground` | `#6E6E6E` | `#52525B` | Secondary text, mixed with 30% of the foreground to stay above 4.5:1 in dark mode |
| `--primary` | `#007ACC` | `#2560A3` | Quota ring and title dot |
| `--chart-1` | `#60A5FA` | `#1D4ED8` | Messages and Sparky accessories |
| `--chart-2` | `#FBBF24` | `#B45309` | Tools |
| `--chart-3` | `#34D399` | `#15803D` | System prompt |

Cards have a 12 px radius and a 1 px border; buttons use 8 px and counters are pills. The typeface is Google Sans Flex, embedded in the HTML, with a 16 px base. The quota ring switches `--primary` to `--warning` from 80% and to `--error` from 95%.

The [`preview/index.html`](preview/index.html) preview opens directly in the browser, with no server. It shows the 472 px panel with fictional data, the 19 Sparky reactions and a light/dark selector that exists only in the preview.

The panel does not open by itself when the app starts: `sidecar.json` has no auto-open field and Antigravity opens the native Overview by default. The HUD opens from the **Extensions** row or the side panel tab; if the tab was open when you closed the app, it may be restored, but that is not documented as guaranteed.

### Meet Sparky

Sparky is the colored star with block eyes that follows the session. Expressions, accessories and movements help you recognize the activity without reading every tool call.

<p align="center"><img src="assets/sparky-reacoes.png" alt="The 19 Sparky reactions in a grid: idle, web search, reading a page, using the browser, reading a file, searching the project, editing a file, terminal command, coordinating subagents, question, generating an image, using a tool, thinking, background timer, waiting, turn ended, done, interrupted and error" width="540"></p>

The 19 reactions, one per `activity-engine` state, captured from the preview. There they are animated, and clicking one makes the panel transition to that state. Done, Interrupted, Error and Turn ended are transient: they last about 6 s and settle into Idle (or Waiting, when the `Stop` arrives with `fullyIdle:false`).

The [`sparky/sparky.html`](sparky/sparky.html) gallery opens the same thing on its own, with no server: the 19 animated reactions, with a theme selector and the loose SVGs in `sparky/sprites/`.

| Reaction | When it appears | What changes in Sparky |
| --- | --- | --- |
| Idle | Waiting for the next message | Open eyes, blinking, a soft float and, now and then, a glance to the sides. |
| Thinking | The model prepares the next response | The body rises and tilts, half-closed eyes look up and a speech bubble with three dots appears. |
| Web search | `search_web` call | Tilts toward a spinning globe, with the gaze sweeping the environment. |
| Using the browser | `webview_browser` call | A browser window with a cursor that reaches the link and clicks. |
| Reading a page | `read_url_content` call | Glasses, smaller eyes and a browser window with a band that scrolls down the lines. |
| Reading a file | `read_file` or `view_file` call | Glasses, a gaze that follows the lines and a magnifier moving across the page. |
| Searching the project | File search or listing | One eye more closed, a restless gaze and a magnifier over a folder. |
| Editing a file | Writing or changing a file | Narrow eyes, a tilted body, lines being written and a moving pencil. |
| Terminal command | Command execution or task management | Faster floating, a focused gaze and a terminal with text being typed and a blinking cursor. |
| Coordinating subagents | Subagent tools or active subagents | An upright body and two mini Sparkys floating, linked by dashed lines. The list shows the detected agents. |
| Question for you | Question or permission request | A tilted head, asymmetric eyes and a bubble with a pulsing question mark. |
| Generating an image | `generate_image` call | Wide-open eyes, a frame with a landscape and a blinking glow. |
| Using a tool | A tool without a reaction of its own | Two gears turning in opposite directions. |
| Background timer | `schedule` call | A low body, a slow float and a stopwatch with a spinning hand. |
| Waiting for the next action | A call returned and the session awaits the next step | A lower body, a slow float and an hourglass that flips. |
| Turn ended | `Stop` with an abnormal ending (`MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS`, `TERMINAL_STEP_TYPE`, `TERMINAL_CUSTOM_HOOK` or no reason) | Closed eyes, a resting body and a rising "z". It does not confirm that the task succeeded. |
| Done | `Stop` with `NO_TOOL_CALL` and finished subagent rows | Three hops, happy eyes (^ ^) and blinking sparks. |
| Interrupted | `Stop` with `USER_CANCELED` and a subagent stopped from the panel or the app | Shakes with anger, frowning brows, squinting eyes, a dripping drop and a sigh. |
| Tool error | `PostToolUse` with a filled `error` (about 4 s) or `Stop` with `ERROR` | Shakes three times and settles, with uneven eyes and a blinking warning triangle. |

The base movement combines a float in 4-second cycles, eight color-variation frames in 8 seconds and blinks in 6.5-second cycles. When the state changes, the SVG stays the same: pose, gaze and accessory change with a short transition, without the mascot disappearing and reappearing. The shadow follows the float. These movements do not represent a quota percentage nor do they prove, on their own, that a task is running.

Technically, Sparky is a 32×32 PNG sprite enlarged with `image-rendering: pixelated`. The eight color variations are generated on a canvas from the same sprite; eyes, glasses and accessories are overlaid SVG. The movement comes from CSS keyframes, not animated frames.

There is no pause button. With the system's **reduce motion** preference, all Sparky animations and transitions stop. States depend on the events and metadata Antigravity provides.

## Getting started

Copy or extract the source tree containing the deployment scripts, then run the commands below as the account that runs the Antigravity App. The scripts install without administrator permissions, reuse Node.js 22+ when available, and otherwise download a portable Node.js 22 build and check its SHA-256 checksum. The plugin uses native Node modules and the Antigravity SDK.

### Ubuntu / Linux (no admin / no `sudo` required)

```bash
bash sync.sh --lang en
```

The plugin is installed in `~/.gemini/config/plugins/usage-hud`. Portable Node.js is installed in `~/.local/share/agy-usage-hud/node`. See the [Ubuntu deployment guide](docs/UBUNTU_DEPLOY.md).

### Windows

```powershell
.\sync.bat -Lang en
```

The plugin is installed in `%USERPROFILE%\.gemini\config\plugins\usage-hud`. Portable Node.js is installed in `%LOCALAPPDATA%\agy-usage-hud\node`.

| Task | Windows | Ubuntu |
| --- | --- | --- |
| Update with a backup | `.\sync.bat -Backup` | `bash sync.sh --backup` |
| Check deployed Hooks and Sidecar | `.\sync.bat -Check` | `bash sync.sh --check` |
| Install from a local Node.js archive | `.\sync.bat -NodeZip .\node-win.zip` | `bash sync.sh --node-tarball ./node-linux.tar.xz` |
| Uninstall | `.\sync.bat -Uninstall` | `bash sync.sh --uninstall` |
| List options | `.\sync.bat -Help` | `bash sync.sh --help` |

In Antigravity, check the plugin under **Customizations > Installed** and open the **AGY - UsageHUD** panel. If the sidecar does not appear, see the activation settings in the [official sidecar documentation](https://antigravity.google/docs/sidecars); do not replace your entire configuration file.

For a Remote SSH workspace, install on the machine and account running the Antigravity App. The App starts the Sidecar and displays the HUD.

The panel does not open by itself when the app starts: `sidecar.json` has no auto-open field and Antigravity opens the native Overview by default. To open it with one click from a chat or artifact, use [Open UsageHUD](sidecar://usage-hud/usage_hud/ui.html); the link requires the plugin enabled and the sidecar running. The tab also appears in the **Extensions** row of the Overview.

After updating only the interface, close and reopen the HUD tab. If the app keeps the old page, restart Antigravity while it is idle. The panel fetches data on its own every 5 seconds; there is no reload button. The [update guide](docs/INTEGRACAO.md) (in Portuguese) explains the limits of that procedure.

### Develop and verify

```bash
npm test          # metrics, integration and scheduled-chat suites (Node.js only)
npm run test:ui   # Playwright UI suites (Chrome plus sidecar_sdk/preload.js)
```

The headless suites use only Node.js 22+ and run in CI on every push and pull request. The visual suites need Playwright, Chrome and an Antigravity installation with its `sidecar_sdk/preload.js`; they accept the path of an already installed Playwright package as the first argument and the preload path as the second — see the test header.

Tests live in the source repository; the release ZIP contains only the plugin and its documentation.

The development history is preserved since 2026-10-30. The interface the plugin runs is `sidecars/usage_hud/ui.html`; the panel preview is in `preview/` and the Sparky sprites in `sparky/`.

## Documentation and help

| Subject | Reference |
| --- | --- |
| Ubuntu non-root deployment guide (EN / 中文) | [docs/UBUNTU_DEPLOY.md](docs/UBUNTU_DEPLOY.md) |
| Installation, updates, integration and limits (PT-BR) | [docs/INTEGRACAO.md](docs/INTEGRACAO.md) |
| Plugin manifest | [plugin.json](plugin.json) |
| Events and hooks | [hooks.json](hooks.json) |
| Sidecar configuration | [sidecar.json](sidecars/usage_hud/sidecar.json) |
| Interactive preview with demo data | [Demo files](https://github.com/ba-lison/agy-usage-hud/tree/main/preview) — open index.html locally |
| Gallery of the 19 Sparky reactions | [sparky/sparky.html](sparky/sparky.html) |
| Bugs and suggestions | [Issues](https://github.com/ba-lison/agy-usage-hud/issues) |
| Chinese version of this README | [README.zh-CN.md](README.zh-CN.md) |
| Portuguese version of this README | [README.pt-BR.md](README.pt-BR.md) |

Contributions through issues or pull requests are welcome. When reporting a problem, include the Antigravity version, the Node version, the system and the steps to reproduce. Remove personal data and credentials from shared screenshots and logs.

### Credits and third-party materials

Google Sans Flex keeps its OFL license. The Gemini symbol and product names keep their owners' rights; they are not relicensed under MIT. This project has no affiliation, sponsorship or endorsement from Google. Details and notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Author and license

Built by [Alison Cruz](https://github.com/ba-lison) · **BALISON**.

Distributed under the [MIT license](LICENSE).

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/assinatura-alison-balison-dark.svg">
    <img src="assets/assinatura-alison-balison.svg" alt="Alison · BALISON" width="280">
  </picture>
  <br>
  <sub>Technology with a human touch.</sub>
</p>
