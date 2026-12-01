---
name: handoff
description: >-
  Generates a complete session handoff document (in the user's language:
  English, Simplified Chinese, or Brazilian Portuguese), opens it in the
  Artifacts side panel (handoff.md), and copies its contents to the clipboard.
  Use when the user asks for "handoff", "session summary", "交接文档",
  "生成交接", "gerar handoff", or when UsageHUD context exceeds 73%.
---

# Session Handoff (`usage-hud`)

When the user requests a session handoff, match the language of the user's conversation (**English**, **Simplified Chinese**, or **Brazilian Portuguese**).

## Step 1: Write the `handoff.md` Artifact

Use `write_file` (or `write_to_file`) with `Overwrite: true` and `ArtifactMetadata` (`UserFacing: true`, `RequestFeedback: false`) to create `<artifactDirectoryPath>/handoff.md` in the current conversation's artifact directory.

Write the contents **without preamble**, in markdown, using the sections matching the user's language:

### English
```markdown
## Objective
What we are trying to achieve, in 2 to 4 sentences.

## Current state
What is already done and verified, and what is in progress.

## Next steps
Numbered, concrete list in the right order.

## Decisions and rationale
Choices already made and why, including discarded options.

## Files and commands
Paths of modified or relevant files, what changed in each, and commands run with their outcomes.

## Errors and open items
Issues encountered, known causes, and unresolved items.

## Preferences and constraints
Explicit user requests that carry over to the next session.

## Prompt for the next session
A code block with the exact text to paste into a new session. It should state that the handoff above is the source of truth, summarize the objective, and ask to start with the first next step.
```

### 中文 (Simplified Chinese)
```markdown
## 目标
用 2 到 4 句话说明当前任务要达成的目标。

## 当前状态
已完成并验证的部分，以及正在进行中的工作。

## 下一步计划
按正确顺序列出具体、可执行的编号步骤。

## 决策与原因
已做出的关键选择及其原因，包括被放弃的方案。

## 文件与命令
修改过或相关的文件路径、每项改动说明，以及运行过的命令和结果。

## 错误与待处理项
遇到的问题、已知原因以及尚未解决的事项。

## 偏好与约束
需要延续到下一次会话的用户明确要求。

## 下次会话提示词
一个代码块，包含可直接粘贴到新会话中的文本：声明以上交接文档为唯一事实来源、概括目标，并指示从第一个下一步计划开始执行。
```

### Português (pt-BR)
```markdown
## Objetivo
O que estou tentando alcançar, em 2 a 4 frases.

## Estado atual
O que já está feito e verificado, e o que está em andamento.

## Próximos passos
Lista numerada, concreta, na ordem certa.

## Decisões e motivos
Escolhas já feitas e por quê, incluindo o que foi descartado.

## Arquivos e comandos
Caminhos dos arquivos alterados ou relevantes, o que mudou em cada um, e os comandos rodados com o resultado.

## Erros e pendências
Problemas encontrados, causa conhecida e o que ainda não foi resolvido.

## Preferências e restrições
Pedidos explícitos meus que valem na próxima sessão.

## Prompt para a próxima sessão
Um bloco de código com o texto exato para eu colar na sessão nova. Ele deve dizer que o handoff acima é a fonte de verdade, resumir o objetivo e pedir para começar pelo primeiro próximo passo.
```

## Step 2: Copy to Clipboard

Right after creating `handoff.md`, run the helper script via `run_command` passing the current conversation's `<artifactDirectoryPath>`:

- **Windows (PowerShell):**
  ```powershell
  node "$env:USERPROFILE/.gemini/config/plugins/usage-hud/scripts/copy-handoff.mjs" "<artifactDirectoryPath>"
  ```
- **Ubuntu / Linux / macOS (Bash):**
  ```bash
  node "$HOME/.gemini/config/plugins/usage-hud/scripts/copy-handoff.mjs" "<artifactDirectoryPath>"
  ```

Concisely confirm to the user (in their language) that the handoff is ready in the side panel and copied to the clipboard (or ready in the panel if no clipboard tool is installed).
