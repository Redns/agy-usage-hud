import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeLocale } from '../sidecars/usage_hud/i18n.mjs'

const CLI_MESSAGES = {
  'pt-BR': {
    usage: 'Uso: node copy-handoff.mjs <artifactDirectoryPath>',
    notFound: p => `Arquivo não encontrado: ${p}`,
    copied: 'Handoff copiado para a área de transferência!',
    ready: 'Handoff pronto no painel (utilitário de área de transferência indisponível).',
  },
  en: {
    usage: 'Usage: node copy-handoff.mjs <artifactDirectoryPath>',
    notFound: p => `File not found: ${p}`,
    copied: 'Handoff copied to clipboard!',
    ready: 'Handoff ready in the panel (no clipboard utility available).',
  },
  'zh-CN': {
    usage: '用法：node copy-handoff.mjs <artifactDirectoryPath>',
    notFound: p => `未找到文件：${p}`,
    copied: '交接文档已复制到剪贴板！',
    ready: '交接文档已在面板中就绪（未检测到可用的剪贴板工具）。',
  },
}

const locale = normalizeLocale(process.env.USAGE_HUD_LANG || process.env.LC_ALL || process.env.LANG, 'en')
const msg = CLI_MESSAGES[locale] || CLI_MESSAGES.en

const artifactDir = process.argv[2]
if (!artifactDir) {
  console.error(msg.usage)
  process.exit(1)
}

const handoffPath = path.join(artifactDir, 'handoff.md')
if (!fs.existsSync(handoffPath)) {
  console.error(msg.notFound(handoffPath))
  process.exit(1)
}

const text = fs.readFileSync(handoffPath, 'utf8')

function tryCopy(command, args, input) {
  const res = spawnSync(command, args, { input, encoding: 'utf8' })
  return !res.error && res.status === 0
}

let copied = false
if (process.platform === 'win32') {
  copied = tryCopy('powershell.exe', ['-NoProfile', '-Command', 'Set-Clipboard -Value ([Console]::In.ReadToEnd())'], text)
} else if (process.platform === 'darwin') {
  copied = tryCopy('pbcopy', [], text)
} else {
  // Linux / Ubuntu: support Wayland (wl-copy) and X11 (xclip, xsel) gracefully without requiring root
  copied =
    (process.env.WAYLAND_DISPLAY && tryCopy('wl-copy', [], text)) ||
    tryCopy('xclip', ['-selection', 'clipboard'], text) ||
    tryCopy('xsel', ['--clipboard', '--input'], text) ||
    tryCopy('wl-copy', [], text)
}

const updateScript = path.join(import.meta.dirname, 'update-hud.mjs')
if (fs.existsSync(updateScript)) {
  spawnSync(process.execPath, [updateScript, artifactDir], { stdio: 'ignore' })
}

console.log(copied ? msg.copied : msg.ready)
