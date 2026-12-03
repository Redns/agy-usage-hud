/**
 * Leitura das fontes reais do Antigravity.
 *
 * Contexto e modelo saem do transcript da conversa; títulos e a árvore de
 * subagentes saem do conversation_summaries.db que o app mantém. Nada aqui
 * inventa número: quando o host não expõe um dado, o campo volta null.
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { classifyTool, describeCall, sanitizeText } from './activity-engine.mjs'
import { getMessages } from './i18n.mjs'

const require = createRequire(import.meta.url)

const TAIL_BYTES = 256 * 1024
const HEAD_BYTES = 64 * 1024
const SUMMARY_TTL_MS = 1000
const MODEL_TTL_MS = 10_000
const ACTIVE_MS = 10 * 60_000

// O Antigravity informa a janela efetiva e os grupos de tokens pelo Language
// Server. Quando o host não expõe o limite (ex.: CSRF indisponível ou SSH
// remoto), o painel pode usar overrides configurados pelo usuário em
// config.json (`modelWindows`) ou uma tabela de referência claramente marcada
// como estimada na interface.

const DEFAULT_MODEL_WINDOWS = [
  [/\(\s*1m\s*\)|\b1m\b/i, 1_000_000],
  [/\bgemini\s*(?:4|3(?:\.\d+)?|2\.5|2\.0|1\.5)\b|\borchestrator\b.*\bargon\b|\bargon\b/i, 1_000_000],
  [/\bclaude\b/i, 200_000],
  [/\bgpt-oss\b/i, 128_000],
  [/\bgpt-4\.1\b/i, 1_000_000],
  [/\bgpt-5\b/i, 400_000],
  [/\bgpt-4o\b|\bgpt-4\b/i, 128_000],
  [/\bo[134](?:-mini|-pro)?\b/i, 200_000],
]

function parsePositiveWindow(value) {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof num === 'number' && Number.isFinite(num) && num > 0 ? Math.round(num) : null
}

function normalizeModelLabel(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[()]/g, ' ')
    .replace(/\bx[\s-]?high\b/g, 'extra high')
    .replace(/\s+/g, ' ')
    .trim()
}

export function resolveContextWindow(rawModel, config = {}) {
  const raw = typeof rawModel === 'string' ? rawModel.trim() : ''
  const baseName = splitModel(raw).name || raw
  const normRaw = normalizeModelLabel(raw)
  const normBase = normalizeModelLabel(baseName)

  const overrides = config?.modelWindows && typeof config.modelWindows === 'object' ? config.modelWindows : null
  if (raw && overrides) {
    let best = null
    let bestScore = -1
    for (const [key, val] of Object.entries(overrides)) {
      const win = parsePositiveWindow(val)
      if (!win) continue
      const normKey = normalizeModelLabel(key)
      if (!normKey) continue
      if (normKey === normRaw) return { window: win, source: 'config' }
      if (normKey === normBase && bestScore < 1000 + normKey.length) {
        best = win
        bestScore = 1000 + normKey.length
      } else if (
        (normRaw.startsWith(`${normKey} `) || normBase.startsWith(`${normKey} `) || normRaw.includes(normKey)) &&
        bestScore < normKey.length
      ) {
        best = win
        bestScore = normKey.length
      }
    }
    if (best !== null) return { window: best, source: 'config' }
  }

  if (raw && config?.fallbackWindows !== false) {
    for (const [pattern, win] of DEFAULT_MODEL_WINDOWS) {
      if (pattern.test(raw) || pattern.test(baseName)) {
        return { window: win, source: 'estimated' }
      }
    }
  }

  const defaultWin = parsePositiveWindow(config?.defaultWindow)
  if (defaultWin !== null) return { window: defaultWin, source: 'config' }

  return { window: null, source: null }
}

const modelCache = new Map()
const taskCache = new Map()
const rolesCache = new Map()
let summariesCache = { at: 0, rows: [] }
let sqlite = null
let sqliteUnavailable = false

export function homeDir() {
  return process.env.USERPROFILE || process.env.HOME || os.homedir()
}

export function brainDirs() {
  const home = homeDir()
  const list = []
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) list.push(path.join(process.env.ANTIGRAVITY_APP_DATA_DIR, 'brain'))
  list.push(path.join(home, '.gemini', 'antigravity', 'brain'))
  list.push(path.join(home, '.gemini', 'antigravity-cli', 'brain'))
  list.push(path.join(home, '.gemini', 'antigravity-ide', 'brain'))
  return [...new Set(list.filter(d => fs.existsSync(d)))]
}

export function transcriptPath(convId, dirs = brainDirs()) {
  if (!convId) return null
  for (const dir of dirs) {
    const file = path.join(dir, convId, '.system_generated', 'logs', 'transcript.jsonl')
    if (fs.existsSync(file)) return file
  }
  return null
}

export function latestConversationId(dirs = brainDirs(), since = 0) {
  // A conversa principal, não um subagente: o painel sem convId deve abrir a
  // sessão que o usuário está vendo, e não o último transcript filho.
  // `since` corta o que veio de uma execução anterior do app: ao abrir de novo,
  // o painel começa zerado até a sessão nova gravar o primeiro turno.
  const childIds = new Set(
    summaries()
      .filter(row => Number(row.nesting_depth) > 0)
      .map(row => row.conversation_id),
  )
  let latest = null
  let latestAt = -1
  for (const dir of dirs) {
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || childIds.has(entry.name)) continue
      const file = path.join(dir, entry.name, '.system_generated', 'logs', 'transcript.jsonl')
      try {
        const at = fs.statSync(file).mtimeMs
        if (at < since) continue
        if (at > latestAt) {
          latestAt = at
          latest = entry.name
        }
      } catch {}
    }
  }
  return latest
}

function readRange(file, start, length) {
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const read = fs.readSync(fd, buffer, 0, length, start)
    return buffer.subarray(0, read).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

// A última parte do arquivo: os passos recentes, sem carregar a sessão inteira.
export function readTail(file, maxBytes = TAIL_BYTES) {
  try {
    const stat = fs.statSync(file)
    const start = Math.max(0, stat.size - maxBytes)
    let text = readRange(file, start, stat.size - start)
    if (start > 0) {
      const firstBreak = text.indexOf('\n')
      text = firstBreak === -1 ? '' : text.slice(firstBreak + 1)
    }
    return text
  } catch {
    return ''
  }
}

export function readHead(file, maxBytes = HEAD_BYTES) {
  try {
    const stat = fs.statSync(file)
    return readRange(file, 0, Math.min(maxBytes, stat.size))
  } catch {
    return ''
  }
}

export function parseSteps(text) {
  const steps = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      steps.push(JSON.parse(line))
    } catch {}
  }
  return steps
}

const MODEL_CHANGE = /Model Selection[`']?\s+from\s+.*?\s+to\s+(.*?)\.(?:\s+No need|\s*$)/

export function modelFromSteps(steps) {
  let model = null
  for (const step of steps) {
    if (step.type !== 'USER_INPUT' || typeof step.content !== 'string') continue
    const match = MODEL_CHANGE.exec(step.content)
    if (match) model = match[1].trim()
  }
  return model
}

// O modelo só aparece no transcript quando a sessão o registra. Guarda o que
// já foi visto para não varrer o começo da conversa a cada consulta.
export function modelFor(convId) {
  if (!convId) return null
  const cached = modelCache.get(convId)
  if (cached && Date.now() - cached.at < MODEL_TTL_MS) return cached.value

  const file = transcriptPath(convId)
  if (!file) return null
  const model = modelFromSteps(parseSteps(readTail(file))) || modelFromSteps(parseSteps(readHead(file)))
  modelCache.set(convId, { value: model, at: Date.now() })
  return model
}

export function splitModel(raw) {
  if (!raw) return { name: null, effort: null }
  const match = /^(.*?)(?:\s*\((.*?)\))?$/.exec(raw)
  return { name: match?.[1]?.trim() || raw, effort: match?.[2]?.trim() || null }
}

// O transcript grava o modelo como id (`gemini-4-neon-high`), com o nível de
// raciocínio no último segmento. O painel mostra o nome legível e o esforço
// separado, igual à troca de modelo que o app registra no começo da conversa.
const EFFORT_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const EFFORT_LABELS = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' }
const MODEL_TOKEN_LABELS = { gpt: 'GPT', oss: 'OSS', ai: 'AI' }

export function splitModelId(raw) {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (!id) return { id: null, family: null, effort: null }
  const parts = id.split('-').filter(Boolean)
  const tail = parts.at(-1)?.toLowerCase()
  const effort = parts.length > 1 && EFFORT_LEVELS.has(tail) ? tail : null
  if (effort) parts.pop()
  return { id, family: parts.join('-') || null, effort }
}

export function modelLabel(family) {
  if (typeof family !== 'string' || !family) return null
  const tokens = family.split('-').filter(Boolean)
  const versions = []
  while (tokens.length > 1 && /^\d+$/.test(tokens.at(-1))) versions.unshift(tokens.pop())
  const words = tokens.map(token => {
    if (/^\d+(\.\d+)?$/.test(token)) return token
    return MODEL_TOKEN_LABELS[token] ?? token.charAt(0).toUpperCase() + token.slice(1)
  })
  const base = words.join(' ')
  return versions.length > 0 ? `${base} ${versions.join('.')}` : base
}

export function modelInfo(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return { id: null, name: null, effort: null }
  if (text.includes('(')) {
    const { name, effort } = splitModel(text)
    return { id: null, name, effort }
  }
  const { id, family, effort } = splitModelId(text)
  return { id, name: modelLabel(family), effort: effort ? EFFORT_LABELS[effort] ?? effort : null }
}

// O prompt real de cada turno é input_tokens + cache_read_tokens. output_tokens
// é o que foi gerado e só entra no prompt do turno seguinte; somá-lo aqui
// inflava o contexto.
export function contextFromSteps(steps) {
  let last = null
  for (const step of steps) {
    if (step.type === 'PLANNER_RESPONSE' && (step.input_tokens !== undefined || step.cache_read_tokens !== undefined)) last = step
  }
  if (!last) return { tokens: null, input: null, cache: null, output: null }
  const input = last.input_tokens || 0
  const cache = last.cache_read_tokens || 0
  return { tokens: input + cache, input, cache, output: last.output_tokens || 0 }
}

export function contextPct(tokens, window) {
  if (!Number.isFinite(tokens) || !Number.isFinite(window) || window <= 0) return null
  return Math.min(100, Math.max(0, Math.round((tokens / window) * 100)))
}

// Quais janelas o plano realmente expõe. Alguns planos (PRO/Ultra e variantes)
// não têm limite de 5h: o painel não pode assumir que o bucket existe.
export function quotaLimits(summary) {
  const group = summary?.groups?.find(item => /gemini models/i.test(item?.displayName ?? ''))
  if (!group || !Array.isArray(group.buckets)) return null
  return {
    fiveHour: group.buckets.some(bucket => bucket?.window === '5h'),
    weekly: group.buckets.some(bucket => bucket?.window === 'weekly'),
  }
}

export function quotaFor(models, raw) {
  if (!raw || !Array.isArray(models)) return null
  const wanted = raw.toLowerCase()
  const normWanted = normalizeModelLabel(raw)
  const match =
    models.find(model => typeof model.label === 'string' && model.label.toLowerCase() === wanted) ??
    models.find(model => typeof model.label === 'string' && model.label.toLowerCase().startsWith(wanted)) ??
    models.find(model => typeof model.label === 'string' && normalizeModelLabel(model.label) === normWanted)
  if (!match) return null
  return {
    label: match.label,
    remainingFraction: typeof match.quotaInfo?.remainingFraction === 'number' ? match.quotaInfo.remainingFraction : null,
    resetTime: match.quotaInfo?.resetTime ?? null,
  }
}

// "2026-11-14 10:55:46.2862034+00:00" não passa no Date.parse do Node.
export function parseDbTime(value) {
  if (typeof value !== 'string' || !value) return null
  const normalized = value.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')
  const at = Date.parse(normalized)
  return Number.isNaN(at) ? null : at
}

function openSummaries() {
  if (sqlite) return sqlite
  if (sqliteUnavailable) return null
  try {
    const file = path.join(homeDir(), '.gemini', 'antigravity', 'conversation_summaries.db')
    if (!fs.existsSync(file)) return null
    const { DatabaseSync } = requireSqlite()
    if (!DatabaseSync) {
      sqliteUnavailable = true
      return null
    }
    sqlite = new DatabaseSync(file, { readOnly: true })
  } catch {
    sqlite = null
  }
  return sqlite
}

function requireSqlite() {
  // node:sqlite é experimental; se a versão do Node não tiver, a árvore de
  // subagentes fica vazia em vez de derrubar o servidor.
  try {
    return require('node:sqlite')
  } catch {
    return {}
  }
}

export function summaries() {
  const now = Date.now()
  if (now - summariesCache.at < SUMMARY_TTL_MS) return summariesCache.rows
  const db = openSummaries()
  if (!db) return summariesCache.rows
  try {
    const rows = db.prepare('select * from conversation_summaries').all()
    summariesCache = { at: now, rows }
    return rows
  } catch {
    try { db.close() } catch {}
    sqlite = null
    return summariesCache.rows
  }
}

export function summaryFor(convId) {
  if (!convId) return null
  return summaries().find(row => row.conversation_id === convId) ?? null
}

export function childrenOf(convId) {
  if (!convId) return []
  const rows = summaries()
  const byParent = new Map()
  for (const row of rows) {
    if (!row.parent_conversation_id) continue
    const list = byParent.get(row.parent_conversation_id) ?? []
    list.push(row)
    byParent.set(row.parent_conversation_id, list)
  }
  const found = []
  const queue = [{ id: convId, depth: 0 }]
  const seen = new Set([convId])
  while (queue.length > 0) {
    const current = queue.shift()
    for (const row of byParent.get(current.id) ?? []) {
      if (seen.has(row.conversation_id)) continue
      seen.add(row.conversation_id)
      const depth = current.depth + 1
      found.push({ ...row, relative_depth: depth })
      queue.push({ id: row.conversation_id, depth })
    }
  }
  return found
}

export function projectOf(workspaceUris) {
  if (typeof workspaceUris !== 'string' || !workspaceUris) return null
  try {
    const uris = JSON.parse(workspaceUris)
    const first = Array.isArray(uris) ? uris[0] : null
    if (typeof first !== 'string') return null
    const clean = decodeURIComponent(first.replace(/^file:\/\/\//i, '')).replace(/\/$/, '')
    return clean.split(/[/\\]/).filter(Boolean).pop() ?? null
  } catch {
    return null
  }
}

// Fallback do título quando o app ainda não indexou a conversa no banco.
export function promptTitle(file, max = 64) {
  if (!file) return null
  const steps = parseSteps(readHead(file, 32 * 1024))
  for (const step of steps) {
    if (step.type !== 'USER_INPUT' || typeof step.content !== 'string') continue
    const text = sanitizeText(step.content.replace(/<[^>]+>/g, ' '), max)
    if (text) return text
  }
  return null
}

// O nome que a aba Overview mostra é o Role do invoke_subagent, não o título
// (que vem vazio). O transcript do pai traz o Role e a resposta com o id criado;
// os dois são pareados na ordem em que aparecem.
function cleanRole(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/^"+|"+$/g, '').trim()
}

export function rolesFor(parentId) {
  if (!parentId) return new Map()
  const cached = rolesCache.get(parentId)
  if (cached && Date.now() - cached.at < 10_000) return cached.map

  const file = transcriptPath(parentId)
  const steps = file ? parseSteps(readTail(file, 512 * 1024)) : []
  const queue = []
  const map = new Map()
  for (const step of steps) {
    if (step.type === 'PLANNER_RESPONSE' && Array.isArray(step.tool_calls)) {
      for (const call of step.tool_calls) {
        if (call?.name !== 'invoke_subagent') continue
        queue.push(cleanRole(call.args?.Role || call.args?.TypeName))
      }
    }
    if (step.type === 'GENERIC' && typeof step.content === 'string' && step.content.includes('Created the following subagent')) {
      const id = /"conversationId"\s*:\s*"([^"]+)"/.exec(step.content)?.[1]
      if (!id) continue
      const role = queue.shift()
      if (role) map.set(id, role)
    }
  }
  rolesCache.set(parentId, { map, at: Date.now() })
  return map
}

function firstTask(file) {
  if (!file) return ''
  const cached = taskCache.get(file)
  if (cached !== undefined) return cached
  const steps = parseSteps(readHead(file, 16 * 1024))
  let task = ''
  for (const step of steps) {
    if (step.type === 'USER_INPUT' && typeof step.content === 'string') {
      task = step.content
      break
    }
    if (step.type === 'SYSTEM_MESSAGE' && typeof step.content === 'string') {
      const match = /content=([\s\S]*?)(?:<\/SYSTEM_MESSAGE>|$)/.exec(step.content)
      if (match) {
        task = match[1]
        break
      }
    }
  }
  const text = sanitizeText(
    task
      .replace(/<USER_REQUEST>/gi, ' ')
      .replace(/<\/USER_REQUEST>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
    96,
  )
  taskCache.set(file, text)
  return text
}

export function childInfo(row, parentWindow, now = Date.now(), locale = 'pt-BR') {
  const msg = getMessages(locale)
  const file = transcriptPath(row.conversation_id)
  const steps = file ? parseSteps(readTail(file, 131_072)) : []
  const lastStep = steps.at(-1) ?? null
  let lastPlanner = null
  for (const step of steps) {
    if (step.type === 'PLANNER_RESPONSE') lastPlanner = step
  }

  const calls = Array.isArray(lastPlanner?.tool_calls) ? lastPlanner.tool_calls : []
  const activeCall = calls.at(-1) ?? null
  const modifiedAt = parseDbTime(row.last_modified_time) ?? 0
  const ended =
    lastStep?.type === 'STOP' ||
    (lastStep?.type === 'PLANNER_RESPONSE' &&
      lastStep.status === 'DONE' &&
      (!Array.isArray(lastStep.tool_calls) || lastStep.tool_calls.length === 0))
  // O subagente pode estar parado num timer/background sem ferramenta ativa; a
  // flag not_fully_idle é o que o app usa para mantê-lo "vivo" na aba Overview.
  const flaggedActive =
    Boolean(row.not_fully_idle) ||
    (typeof row.status === 'string' && row.status !== 'CASCADE_RUN_STATUS_IDLE')
  const running = flaggedActive || (!ended && modifiedAt > 0 && now - modifiedAt < ACTIVE_MS)
  const background = steps
    .slice(-8)
    .some(step => typeof step.content === 'string' && /background task|Task Description: Timer/i.test(step.content))

  const reading = contextFromSteps(steps)
  const tokens = reading.tokens
  const pct = contextPct(tokens, parentWindow)
  const agent = typeof row.agent_name === 'string' ? row.agent_name : ''
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  const role = rolesFor(row.parent_conversation_id).get(row.conversation_id) ?? ''

  return {
    id: row.conversation_id,
    name: role || title || msg.agentLabels[agent] || msg.subagentFallback,
    agent,
    task: firstTask(file) || (running ? msg.taskProcessing : msg.taskIdle),
    detail: activeCall
      ? describeCall(activeCall, locale)
      : running
        ? background || !activeCall
          ? msg.detailWaitingBg
          : msg.detailWorking
        : msg.detailReturned,
    kind: running ? (activeCall ? classifyTool(activeCall.name) : 'agents') : 'ended',
    status: running ? 'running' : 'idle',
    depth: row.relative_depth ?? 1,
    parentId: typeof row.parent_conversation_id === 'string' ? row.parent_conversation_id : null,
    killed: Boolean(row.killed),
    lastSeen: modifiedAt ? new Date(modifiedAt).toISOString() : null,
    lastSeenMs: modifiedAt,
    context: {
      tokens,
      pct,
      window: parentWindow,
    },
  }
}

/* ---------------- tarefas em segundo plano ---------------- */

// `run_command` com execução assíncrona vira uma task do app
// (`<conv>/task-<step>`). O transcript do pai registra o começo ("Tool is
// running as a background task"), o fim (mensagem do sistema com "finished
// with result") e o cancelamento. O modelo é o da resposta que disparou a
// task, guardada no último PLANNER_RESPONSE antes do começo.
const TASK_START = 'Tool is running as a background task with task id:'
const TASK_FINISH = 'finished with result'
const TASK_CANCEL = 'cancelled.'
const TASK_INDEX_LIMIT = 400
const taskIndexCache = new Map()

function newTaskIndex(file) {
  return { file, offset: 0, remainder: '', lastModel: null, tasks: new Map() }
}

function taskTitle(description) {
  let line = String(description || '').split('\n').map(part => part.trim()).find(Boolean) || ''
  line = line.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, '')
  line = line.replace(/^(?:cd\s+[^&]+&&\s*)+/i, '')
  line = line.replace(/^(?:bash|sh)\s+-c\s+/, '')
  if (/^(?:python3?|node)\s*-?\s*<</.test(line)) line = `${line.split(/\s*<</)[0]} (script)`
  return sanitizeText(line, 72)
}

function taskTimeMs(value) {
  if (typeof value !== 'string' || !value) return null
  const parsed = parseDbTime(value) ?? Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function rememberTask(state, step, content) {
  const rest = content.slice(content.indexOf(TASK_START) + TASK_START.length).trim()
  const id = rest.split(/[\s|]/)[0]
  if (!id || state.tasks.has(id)) return
  const description = /Task Description:\s*([\s\S]*)$/.exec(content)?.[1]?.trim() || ''
  const startedAt = typeof step.created_at === 'string' ? step.created_at : null
  state.tasks.set(id, {
    id,
    stepIndex: Number.isInteger(step.step_index) ? step.step_index : null,
    startedAt,
    startedAtMs: taskTimeMs(startedAt),
    endedAt: null,
    endedAtMs: null,
    status: 'running',
    title: taskTitle(description),
    description,
    model: state.lastModel,
  })
}

function ingestTaskLine(line, state) {
  if (!line) return
  if (line.includes('PLANNER_RESPONSE')) {
    const match = /^\{"step_index":\d+,"source":"[A-Z_]*","type":"PLANNER_RESPONSE"[^}]*?"model":"([^"]+)"/.exec(line)
    if (match) state.lastModel = match[1]
  }
  if (!line.includes(TASK_START) && !line.includes(TASK_FINISH) && !line.includes(TASK_CANCEL)) return

  let step
  try {
    step = JSON.parse(line)
  } catch {
    return
  }
  const content = typeof step.content === 'string' ? step.content : ''
  if (!content) return

  if (content.includes(TASK_START)) {
    rememberTask(state, step, content)
    return
  }

  const endedAt = typeof step.created_at === 'string' ? step.created_at : null
  const endedAtMs = taskTimeMs(endedAt)
  if (content.includes(TASK_FINISH)) {
    const id = /sender=([^\s]+)/.exec(content)?.[1] ?? /Task id "([^"]+)"/.exec(content)?.[1]
    const task = id ? state.tasks.get(id) : null
    if (task && !task.endedAtMs) {
      task.status = 'done'
      task.endedAt = endedAt
      task.endedAtMs = endedAtMs
    }
    return
  }

  const cancelled = /Task "([^"]+)" cancelled\./.exec(content)?.[1]
  const task = cancelled ? state.tasks.get(cancelled) : null
  if (task && !task.endedAtMs) {
    task.status = 'cancelled'
    task.endedAt = endedAt
    task.endedAtMs = endedAtMs
  }
}

// Leitura incremental: cada poll só consome o que o transcript cresceu, então
// uma conversa de vários MB não é relida a cada 5 s.
export function taskIndex(convId) {
  if (!convId) return new Map()
  const file = transcriptPath(convId)
  if (!file) return new Map()
  let state = taskIndexCache.get(convId)
  if (!state || state.file !== file) {
    state = newTaskIndex(file)
    taskIndexCache.set(convId, state)
  }

  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return state.tasks
  }
  if (stat.size < state.offset) {
    state = newTaskIndex(file)
    taskIndexCache.set(convId, state)
  }
  if (stat.size === state.offset) return state.tasks

  let text
  try {
    text = state.remainder + readRange(file, state.offset, stat.size - state.offset)
    state.offset = stat.size
  } catch {
    return state.tasks
  }

  const lines = text.split('\n')
  state.remainder = lines.pop() ?? ''
  for (const line of lines) ingestTaskLine(line, state)

  // Conversas longas acumulam centenas de tasks; o painel só usa as recentes.
  if (state.tasks.size > TASK_INDEX_LIMIT) {
    const keep = [...state.tasks.values()]
      .sort((a, b) => (b.startedAtMs ?? 0) - (a.startedAtMs ?? 0))
      .slice(0, TASK_INDEX_LIMIT)
    state.tasks = new Map(keep.map(task => [task.id, task]))
  }
  return state.tasks
}

export function formatReset(reset, now = Date.now(), locale = 'pt-BR') {
  if (!(reset instanceof Date) || Number.isNaN(reset.getTime())) return null
  const msg = getMessages(locale)
  const pad = value => String(value).padStart(2, '0')
  const clock = `${pad(reset.getHours())}:${pad(reset.getMinutes())}`
  const today = new Date(now).toDateString() === reset.toDateString()
  if (today) return msg.todayAt(clock)
  const days = Math.round((reset.getTime() - now) / 86_400_000)
  if (days < 7) return `${msg.weekdays[reset.getDay()]} ${clock}`
  return msg.dateShort(pad(reset.getDate()), pad(reset.getMonth() + 1), clock)
}

export function timeLeft(ms) {
  if (!Number.isFinite(ms)) return null
  const minutes = Math.max(0, Math.round(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days > 0) return `${days}d ${hours % 24}h`
  return hours > 0 ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}min`
}

// Rótulo curto para o detalhe: "3h30", "4d14h", "6d". O rodapé e a lista
// usam a mesma leitura para não misturar formatos.
export function compactTimeLeft(ms) {
  if (!Number.isFinite(ms)) return null
  const minutes = Math.max(0, Math.round(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days > 0) return `${days}d${hours % 24 ? `${hours % 24}h` : ''}`
  if (hours > 0) return `${hours}h${minutes % 60 ? String(minutes % 60).padStart(2, '0') : ''}`
  return `${minutes}min`
}

function quotaWindowReading(bucket, now = Date.now(), locale = 'pt-BR') {
  const msg = getMessages(locale)
  const rawFraction = typeof bucket?.remainingFraction === 'number' ? bucket.remainingFraction : null
  const reset = bucket?.resetTime ? new Date(bucket.resetTime) : null
  const validReset = reset && !Number.isNaN(reset.getTime()) ? reset : null
  const rawTimeLeftMs = validReset ? validReset.getTime() - now : null
  // Quando o horário de reset da janela já passou mas o Language Server ainda
  // devolve o snapshot anterior (só revalida ao abrir o View Usage), a janela
  // de 5h (ou semanal) já virou e a cota restante volta para 100%.
  const expired = rawTimeLeftMs !== null && rawTimeLeftMs <= 0
  const fraction = rawFraction === null ? null : (expired ? 1 : rawFraction)
  const timeLeftMs = validReset ? Math.max(0, rawTimeLeftMs) : null
  return {
    exposed: fraction !== null,
    expired,
    remainingPct: fraction === null ? null : Math.round(fraction * 100),
    consumedPct: fraction === null ? null : Math.round((1 - fraction) * 100),
    resetsAt: validReset ? validReset.toISOString() : null,
    resetLabel: timeLeftMs === null ? null : timeLeftMs <= 0 ? msg.resetNow : msg.resetIn(compactTimeLeft(timeLeftMs)),
    timeLeftMs,
    timeLeft: timeLeftMs === null ? null : timeLeft(timeLeftMs),
    days: timeLeftMs === null ? null : Math.floor(timeLeftMs / 86_400_000),
    hours: timeLeftMs === null ? null : Math.floor((timeLeftMs % 86_400_000) / 3_600_000),
    minutes: timeLeftMs === null ? null : Math.floor((timeLeftMs % 3_600_000) / 60_000),
  }
}

function quotaWindowName(bucket, locale = 'pt-BR') {
  const msg = getMessages(locale)
  if (bucket?.window === '5h') return msg.window5h
  if (bucket?.window === 'weekly') return msg.windowWeekly
  return bucket?.window || bucket?.displayName || msg.windowFallback
}

function quotaModelMatches(displayName, model) {
  const name = String(displayName || '').toLowerCase()
  if (!name || /gemini models|claude and gpt/.test(name)) return false
  const tokens = name
    .split(/[^a-z0-9.]+/)
    .filter(token => token.length >= 4 && !['gemini', 'models', 'weekly', 'limit', 'remaining'].includes(token))
  return tokens.some(token => model.includes(token))
}

function quotaGroupModels(group) {
  const text = String(group?.description || '')
  const listed = /models within this group:\s*(.+)$/i.exec(text)?.[1]
  return listed
    ? listed.split(',').map(name => name.trim().toLowerCase()).filter(Boolean)
    : []
}

function quotaModelInGroup(model, group) {
  const names = quotaGroupModels(group)
  if (names.length === 0) return false
  return names.some(name => model === name || model.startsWith(`${name} `) || model.startsWith(`${name}(`))
}

function quotaFamilyGroup(groups, model) {
  if (/claude|gpt/.test(model)) {
    const group = groups.find(item => /claude.*gpt/.test(String(item.displayName || '').toLowerCase())) ?? null
    return group && quotaModelInGroup(model, group) ? group : null
  }
  if (/gemini|argon|orchestrator/.test(model)) {
    const group = groups.find(item => /gemini models/.test(String(item.displayName || '').toLowerCase())) ?? null
    if (!group) return null
    return /argon|orchestrator|gemini\s*4\s*neon/.test(model) || quotaModelInGroup(model, group) ? group : null
  }
  return null
}

function quotaDetailRow(bucket, name, now, locale = 'pt-BR') {
  if (bucket?.disabled === true) {
    return { name, notApplicable: true, remainingPct: null, resetLabel: null }
  }
  const reading = quotaWindowReading(bucket, now, locale)
  return {
    name,
    remainingPct: reading.remainingPct,
    resetLabel: reading.resetLabel,
  }
}

function quotaRingReading(bucket, now = Date.now(), locale = 'pt-BR') {
  if (!bucket) return null
  if (bucket.disabled === true) {
    return {
      exposed: false,
      disabled: true,
      remainingPct: null,
      consumedPct: null,
      resetsAt: null,
      resetLabel: null,
      timeLeftMs: null,
      timeLeft: null,
      days: null,
      hours: null,
    }
  }
  return { ...quotaWindowReading(bucket, now, locale), disabled: false }
}

// A cota real do host vem de RetrieveUserQuotaSummary. Cada grupo traz a janela
// de 5 horas e a semanal; o painel usa a janela principal do modelo ativo e
// deixa as demais no detalhe. Sem grupo correspondente, devolve null para o
// chamador cair na cota antiga de clientModelConfigs.
export function quotaSummaryReading(summary, rawModel, now = Date.now(), locale = 'pt-BR') {
  const msg = getMessages(locale)
  const groups = Array.isArray(summary?.groups) ? summary.groups.filter(group => Array.isArray(group?.buckets)) : []
  if (!rawModel || groups.length === 0) return null
  const model = String(rawModel).toLowerCase()
  const family = quotaFamilyGroup(groups, model)
  const ownGroups = groups.filter(group => group !== family && quotaModelMatches(group.displayName, model))
  const familyBuckets = family?.buckets ?? []

  let fiveHour = familyBuckets.find(bucket => bucket.window === '5h') ?? null
  let weekly = familyBuckets.find(bucket => bucket.window === 'weekly') ?? null
  let primaryBucket = fiveHour && fiveHour.disabled !== true ? fiveHour : weekly
  let primaryGroup = family

  if (!primaryBucket) {
    for (const group of ownGroups) {
      const ownFiveHour = group.buckets.find(item => item.window === '5h') ?? null
      const ownWeekly = group.buckets.find(item => item.window === 'weekly') ?? null
      const bucket = (ownFiveHour && ownFiveHour.disabled !== true ? ownFiveHour : ownWeekly) ?? group.buckets[0]
      if (bucket) {
        primaryBucket = bucket
        primaryGroup = group
        if (!fiveHour && ownFiveHour) fiveHour = ownFiveHour
        if (!weekly && ownWeekly) weekly = ownWeekly
        break
      }
    }
  }
  if (!primaryBucket) return null

  const primary = quotaWindowReading(primaryBucket, now, locale)
  const fiveHourReading = quotaRingReading(fiveHour, now, locale)
  const weeklyReading = quotaRingReading(weekly, now, locale)
  const detail = []
  if (primaryBucket === fiveHour) {
    if (weekly) detail.push(quotaDetailRow(weekly, msg.detailWeekly, now, locale))
  } else if (fiveHour) {
    detail.push(quotaDetailRow(fiveHour, msg.detail5h, now, locale))
  }

  for (const group of ownGroups) {
    for (const bucket of group.buckets) {
      if (bucket === primaryBucket) continue
      if (bucket === weekly) continue
      detail.push(quotaDetailRow(bucket, msg.detailOwn(group.displayName), now, locale))
    }
  }

  const groupName = primaryGroup?.displayName ?? family?.displayName ?? null
  let note = null
  if (primaryBucket === fiveHour) {
    note = msg.notePrimary5h
  } else if (fiveHour?.disabled === true) {
    note = msg.noteWeeklyExhausted
  }

  return {
    exposed: primary.exposed,
    modelLabel: rawModel,
    group: groupName,
    source: 'language-server',
    window: quotaWindowName(primaryBucket, locale),
    windowKey: primaryBucket.window || null,
    remainingPct: primary.remainingPct,
    consumedPct: primary.consumedPct,
    resetsAt: primary.resetsAt,
    resetLabel: primary.resetLabel,
    timeLeftMs: primary.timeLeftMs,
    timeLeft: primary.timeLeft,
    days: primaryBucket.window === 'weekly' ? primary.days : null,
    hours: primaryBucket.window === 'weekly' ? primary.hours : null,
    fiveHour: fiveHourReading,
    weekly: weeklyReading,
    detail,
    note,
  }
}

export function quotaReading(quota, now = Date.now(), locale = 'pt-BR') {
  if (!quota) {
    return {
      exposed: false,
      modelLabel: null,
      consumedPct: null,
      remainingPct: null,
      resetsAt: null,
      resetLabel: null,
      timeLeftMs: null,
      timeLeft: null,
      window: null,
      windowKey: null,
      fiveHour: null,
      weekly: null,
      detail: [],
      note: null,
    }
  }
  const reset = quota.resetTime ? new Date(quota.resetTime) : null
  const validReset = reset && !Number.isNaN(reset.getTime()) ? reset : null
  const hasFraction = typeof quota.remainingFraction === 'number'
  const rawTimeLeftMs = validReset ? validReset.getTime() - now : null
  const expired = rawTimeLeftMs !== null && rawTimeLeftMs <= 0
  const effectiveFraction = hasFraction ? (expired ? 1 : quota.remainingFraction) : null
  const timeLeftMs = validReset ? Math.max(0, rawTimeLeftMs) : null
  const is5h = timeLeftMs !== null && timeLeftMs <= 6 * 3_600_000
  const singleReading = {
    exposed: hasFraction,
    disabled: false,
    expired,
    consumedPct: hasFraction ? Math.round((1 - effectiveFraction) * 100) : null,
    remainingPct: hasFraction ? Math.round(effectiveFraction * 100) : null,
    resetsAt: validReset ? validReset.toISOString() : null,
    resetLabel: validReset ? formatReset(validReset, now, locale) : null,
    timeLeftMs,
    timeLeft: timeLeftMs !== null ? timeLeft(timeLeftMs) : null,
    days: timeLeftMs !== null ? Math.floor(timeLeftMs / 86_400_000) : null,
    hours: timeLeftMs !== null ? Math.floor((timeLeftMs % 86_400_000) / 3_600_000) : null,
    minutes: timeLeftMs !== null ? Math.floor((timeLeftMs % 3_600_000) / 60_000) : null,
  }
  return {
    exposed: hasFraction,
    modelLabel: quota.label,
    consumedPct: singleReading.consumedPct,
    remainingPct: singleReading.remainingPct,
    resetsAt: singleReading.resetsAt,
    resetLabel: singleReading.resetLabel,
    timeLeftMs: singleReading.timeLeftMs,
    timeLeft: singleReading.timeLeft,
    window: null,
    windowKey: is5h ? '5h' : 'weekly',
    fiveHour: is5h ? singleReading : null,
    weekly: is5h ? null : singleReading,
    detail: [],
    note: null,
  }
}

