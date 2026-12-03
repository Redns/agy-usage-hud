import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createActivityModel } from './activity-engine.mjs'
import { getActivityTexts, getMessages, normalizeLocale } from './i18n.mjs'
import { createScheduledChat } from './scheduled-chat.mjs'
import {
  childInfo,
  childrenOf,
  contextFromSteps,
  contextPct,
  homeDir,
  latestConversationId,
  modelFor,
  modelInfo,
  parseDbTime,
  parseSteps,
  projectOf,
  promptTitle,
  quotaFor,
  quotaLimits,
  quotaReading,
  quotaSummaryReading,
  readHead,
  readTail,
  resolveContextWindow,
  splitModel,
  summaryFor,
  taskIndex,
  transcriptPath,
} from './metrics.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Marca de quando o app subiu: o carregamento deste sidecar, que sobe junto com
// o app. Tudo que for mais antigo é sessão da execução anterior e não deve
// aparecer no painel recém-aberto. O log do Language Server não serve de âncora:
// o app trunca o arquivo em vez de recriá-lo, então a data de criação fica
// meses atrás e qualquer conversa de hoje passaria pelo corte.
const RUN_STARTED_AT = Date.now()

// Session state storage: Map<conversationId, ActivityModel>
const sessionModels = new Map()

function readPluginConfig() {
  try {
    const file = path.join(__dirname, 'config.json')
    if (!fs.existsSync(file)) return {}
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function configuredDefaultLocale() {
  if (process.env.USAGE_HUD_LANG) return normalizeLocale(process.env.USAGE_HUD_LANG, null)
  const cfg = readPluginConfig()
  if (typeof cfg.lang === 'string' && cfg.lang.trim()) return normalizeLocale(cfg.lang, null)
  return null
}

function configuredWindowOptions() {
  const cfg = readPluginConfig()
  const modelWindows = {}
  if (cfg.modelWindows && typeof cfg.modelWindows === 'object' && !Array.isArray(cfg.modelWindows)) {
    Object.assign(modelWindows, cfg.modelWindows)
  }
  if (process.env.USAGE_HUD_CONTEXT_WINDOWS) {
    try {
      const parsed = JSON.parse(process.env.USAGE_HUD_CONTEXT_WINDOWS)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        Object.assign(modelWindows, parsed)
      }
    } catch {}
  }

  let fallbackWindows = cfg.fallbackWindows !== false
  if (process.env.USAGE_HUD_FALLBACK_WINDOWS !== undefined) {
    const flag = String(process.env.USAGE_HUD_FALLBACK_WINDOWS).trim().toLowerCase()
    fallbackWindows = !['0', 'false', 'no', 'off'].includes(flag)
  }

  const defaultWindow = process.env.USAGE_HUD_DEFAULT_WINDOW ?? cfg.defaultWindow ?? null
  return { modelWindows, defaultWindow, fallbackWindows }
}

function resolveLocale(parsedUrl, bodyLang = null) {
  const fromQuery = parsedUrl?.searchParams?.get('lang')
  if (fromQuery) return normalizeLocale(fromQuery, 'pt-BR')
  if (bodyLang) return normalizeLocale(bodyLang, 'pt-BR')
  return configuredDefaultLocale() || 'pt-BR'
}

/* ---------------- quota do host ---------------- */

// A cota por modelo vem do Language Server do próprio app. O percentual só
// existe quando o modelo informa remainingFraction; sem isso, o painel mostra
// a renovação e nenhum número.
const configsCache = { at: 0, models: [] }
const csrfCache = { at: 0, port: 0, token: null }
const baseCache = { at: 0, base: '' }

// Varredura dos logs do Language Server: o app pode escrever centenas de MB.
// O diretório é relido no máximo a cada 15 s e cada arquivo tem só as pontas
// lidas (a porta aparece no começo quando o log é truncado e no fim quando é
// incremental), em vez de carregar o arquivo inteiro a cada poll do painel.
const LOG_SCAN_TTL_MS = 15_000
const LOG_HEAD_BYTES = 64 * 1024
const LOG_TAIL_BYTES = 1024 * 1024
const logFilesCache = { at: 0, files: [] }
const logPortsCache = { at: 0, ports: [] }

function languageServerLogFiles() {
  const now = Date.now()
  if (now - logFilesCache.at < LOG_SCAN_TTL_MS) return logFilesCache.files
  const home = homeDir()
  const files = []
  const logDirs = []

  if (process.env.ANTIGRAVITY_LS_LOG) files.push(process.env.ANTIGRAVITY_LS_LOG)
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    logDirs.push(path.join(process.env.ANTIGRAVITY_APP_DATA_DIR, 'logs'))
  }

  // Windows (%APPDATA%\Antigravity\logs)
  const roam = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
  logDirs.push(path.join(roam, 'Antigravity', 'logs'))

  // Linux / Ubuntu (XDG user directories & Remote SSH hub server, no root required)
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  const xdgState = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state')
  const xdgData = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share')
  logDirs.push(
    path.join(xdgConfig, 'Antigravity', 'logs'),
    path.join(xdgConfig, 'antigravity', 'logs'),
    path.join(xdgState, 'Antigravity', 'logs'),
    path.join(xdgState, 'antigravity', 'logs'),
    path.join(xdgData, 'Antigravity', 'logs'),
    path.join(xdgData, 'antigravity', 'logs'),
    path.join(home, '.gemini', 'antigravity', 'logs'),
    path.join(home, '.antigravity-hub-server', 'data'),
    path.join(home, '.antigravity-hub-server', 'logs'),
    path.join(home, '.antigravity-server', 'data'),
    path.join(home, '.antigravity-server', 'data', 'logs'),
    path.join(home, '.antigravity-server', 'logs'),
  )

  // macOS
  logDirs.push(path.join(home, 'Library', 'Application Support', 'Antigravity', 'logs'))

  const isLsLogName = name => /^(?:language_server(?:[._-].*)?|ls-[\w.-]+)\.log$/i.test(name)

  for (const dir of [...new Set(logDirs)]) {
    files.push(path.join(dir, 'language_server.log'))
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isFile() && isLsLogName(entry.name)) {
          files.push(path.join(dir, entry.name))
        } else if (entry.isDirectory()) {
          const subDir = path.join(dir, entry.name)
          files.push(path.join(subDir, 'language_server.log'))
          try {
            for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
              if (sub.isFile() && isLsLogName(sub.name)) files.push(path.join(subDir, sub.name))
            }
          } catch {}
        }
      }
    } catch {}
  }

  const existing = []
  for (const file of [...new Set(files)]) {
    try {
      const stat = fs.statSync(file)
      if (stat.isFile()) existing.push({ file, mtimeMs: stat.mtimeMs })
    } catch {}
  }
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs)
  logFilesCache.files = existing.map(entry => entry.file)
  logFilesCache.at = now
  return logFilesCache.files
}

function languageServerLogPorts() {
  const now = Date.now()
  if (now - logPortsCache.at < LOG_SCAN_TTL_MS) return logPortsCache.ports
  const found = []
  for (const file of languageServerLogFiles()) {
    try {
      // Cabeça + cauda na ordem do arquivo; o reverse abaixo deixa o mais novo primeiro.
      const log = readHead(file, LOG_HEAD_BYTES) + '\n' + readTail(file, LOG_TAIL_BYTES)
      const ports = [...log.matchAll(/listening on random port at (\d+) for HTTP(?!S)\b/g)]
        .map(match => parseInt(match[1], 10))
        .filter(port => Number.isFinite(port) && port > 0)
        .reverse()
      found.push(...ports)
    } catch {}
  }
  // Newest log & newest port first: the app spawns HTTPS and HTTP listeners,
  // and only the HTTP listener should be queried over plain HTTP.
  logPortsCache.ports = [...new Set(found)]
  logPortsCache.at = now
  return logPortsCache.ports
}

// O app reinicia o Language Server com outra porta e pode deixar mais de um
// vivo (app e CLI). Em vez de confiar em uma única porta, os candidatos são
// testados e o que responde fica em cache até falhar.
function languageServerCandidates() {
  const list = []
  const cached = baseCache.base
  if (cached && Date.now() - baseCache.at < 5 * 60_000) list.push(cached)
  const env = process.env.ANTIGRAVITY_LS_ADDRESS
  if (env) list.push(env.replace(/\/$/, ''))
  for (const port of languageServerLogPorts()) list.push(`http://127.0.0.1:${port}`)
  return [...new Set(list)]
}

function forgetLanguageServer() {
  baseCache.base = ''
  baseCache.at = 0
  csrfCache.at = 0
}

function request(port, pathname, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: pathname, method, headers }, res => {
      let data = ''
      res.on('data', chunk => (data += chunk))
      res.on('end', () => resolve(data))
    })
    req.on('error', reject)
    req.setTimeout(2000, () => {
      req.destroy()
      reject(new Error('timeout'))
    })
    if (body !== null) req.write(body)
    req.end()
  })
}

async function csrfFor(port) {
  if (csrfCache.port === port && Date.now() - csrfCache.at < 5 * 60_000) return csrfCache.token
  const html = await request(port, '/')
  const token = /"csrfToken"\s*:\s*"([^"]+)"/.exec(html)?.[1] ?? null
  if (token) {
    csrfCache.port = port
    csrfCache.token = token
    csrfCache.at = Date.now()
  }
  return token
}

async function modelConfigs() {
  const now = Date.now()
  if (now - configsCache.at < 30_000) return configsCache.models
  const base = await resolveLanguageServerBase()
  if (!base) return configsCache.models
  try {
    const port = Number(new URL(base).port) || 0
    const csrf = await languageServerCsrf(base)
    if (!csrf) return configsCache.models
    const body = await request(port, '/exa.language_server_pb.LanguageServerService/GetUserStatus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': csrf },
      body: '{}',
    })
    const models = JSON.parse(body)?.userStatus?.cascadeModelConfigData?.clientModelConfigs
    if (Array.isArray(models)) {
      configsCache.models = models
      configsCache.at = now
    }
  } catch {
    // Porta ou CSRF mudaram (o app reiniciou): relê o log na próxima consulta.
    forgetLanguageServer()
  }
  return configsCache.models
}

// RetrieveUserQuotaSummary traz os grupos reais do View Usage: Gemini Models,
// Claude and GPT models e a cota própria do Gemini 4 Argon. Cada grupo tem a
// janela de 5 horas e a semanal. O painel usa o grupo do modelo ativo; sem
// essa resposta, mantém a cota antiga de clientModelConfigs.
const quotaCache = { at: 0, summary: null }
const quotaInFlight = { promise: null }

function quotaSummaryHasExpiredBucket(summary, now = Date.now()) {
  if (!summary || !Array.isArray(summary.groups)) return false
  for (const group of summary.groups) {
    if (!Array.isArray(group?.buckets)) continue
    for (const bucket of group.buckets) {
      if (bucket?.disabled === true || !bucket?.resetTime) continue
      const at = Date.parse(bucket.resetTime)
      if (Number.isFinite(at) && at <= now) return true
    }
  }
  return false
}

async function quotaSummary({ force = false, allowStale = true } = {}) {
  const now = Date.now()
  const expired = quotaSummaryHasExpiredBucket(quotaCache.summary, now)
  if (!force && !expired && now - quotaCache.at < 15_000) return quotaCache.summary
  quotaInFlight.promise ??= (async () => {
    const base = await resolveLanguageServerBase()
    if (!base) return null
    try {
      const csrf = await languageServerCsrf(base)
      const body = Buffer.from(JSON.stringify({}), 'utf8')
      const res = await postRaw(
        base,
        '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary',
        body,
        'application/json',
        csrf,
      )
      if (res.status === 200) {
        const summary = JSON.parse(res.body)?.response ?? null
        if (summary && Array.isArray(summary.groups)) {
          quotaCache.summary = summary
          quotaCache.at = now
          return summary
        }
      }
    } catch {
      // Porta ou CSRF mudaram: a próxima consulta resolve de novo.
      forgetLanguageServer()
    }
    return null
  })().finally(() => {
    quotaInFlight.promise = null
  })
  return await quotaInFlight.promise ?? (allowStale ? quotaCache.summary : null)
}

/* ---------------- contexto detalhado ---------------- */

// O Language Server expõe o estado do agente via Connect (server streaming).
// O primeiro frame já traz contextWindowUsage com o total, o limite efetivo do
// app e os grupos de tokens. Lemos só o primeiro frame e fechamos a conexão.
const contextCache = new Map()
const contextInFlight = new Map()

function connectFirstFrame(base, pathname, body, csrf) {
  const target = new URL(pathname, `${base}/`)
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      req.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    const req = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      path: target.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/connect+json',
        'Content-Length': body.length,
        'Connect-Protocol-Version': '1',
        ...(csrf ? { 'x-codeium-csrf-token': csrf } : {}),
      },
    }, res => {
      if (res.statusCode !== 200) {
        finish(new Error(`HTTP ${res.statusCode}`))
        return
      }
      res.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk])
        if (buffer.length < 5) return
        const length = buffer.readUInt32BE(1)
        if (buffer.length < 5 + length) return
        finish(null, buffer.subarray(5, 5 + length).toString('utf8'))
      })
      res.on('end', () => finish(new Error('stream encerrou sem frame')))
    })
    req.on('error', err => finish(err))
    req.setTimeout(3500, () => finish(new Error('timeout')))
    req.write(body)
    req.end()
  })
}

function contextGroups(groups) {
  if (!Array.isArray(groups)) return []
  return groups.map(group => ({
    name: typeof group.name === 'string' ? group.name : '',
    type: typeof group.type === 'string' ? group.type : '',
    source: typeof group.source === 'string' ? group.source : '',
    tokens: Number.isFinite(group.numTokens) ? group.numTokens : 0,
    children: contextGroups(group.children),
  }))
}

function fetchContextUsage(convId) {
  if (!convId) return Promise.resolve(null)
  const cached = contextCache.get(convId)
  if (cached && Date.now() - cached.at < 4000) return Promise.resolve(cached.value)
  if (contextInFlight.has(convId)) return contextInFlight.get(convId)
  const pending = loadContextUsage(convId)
    .catch(() => null)
    .finally(() => contextInFlight.delete(convId))
  contextInFlight.set(convId, pending)
  return pending
}

// Qualquer falha do Language Server (porta velha, raiz/CSRF recusados, frame
// inválido) vira null: /api/activity e /api/stats seguem pelo transcript em vez
// de responder 500 e congelar o mascote. O null também fica 4 s em cache.
async function loadContextUsage(convId) {
  let value = null
  try {
    value = await readContextUsage(convId)
  } catch {
    value = null
  }
  contextCache.set(convId, { at: Date.now(), value })
  return value
}

// O mesmo frame do StreamAgentStateUpdates traz as tasks de `run_command`
// assíncronas que o app mostra como "N tasks running". É a única fonte que
// bate com a UI do Antigravity: o transcript registra o começo e o fim, mas
// não sabe quais continuam vivas.
function backgroundTaskList(update) {
  const items = update?.backgroundTasksUpdate?.backgroundTasks
  if (!Array.isArray(items)) return []
  const list = []
  for (const item of items) {
    const snapshot = item?.taskSnapshot
    if (!snapshot || typeof snapshot.taskId !== 'string') continue
    const startedAt = typeof snapshot.startTime === 'string' && snapshot.startTime
      ? snapshot.startTime
      : item?.step?.metadata?.startedAt || item?.step?.metadata?.createdAt || null
    const status = String(item?.step?.status || '').replace(/^CORTEX_STEP_STATUS_/, '').toLowerCase()
    list.push({
      id: snapshot.taskId,
      tool: typeof snapshot.toolName === 'string' ? snapshot.toolName : null,
      title: typeof snapshot.toolSummary === 'string' ? snapshot.toolSummary.trim() : null,
      description: typeof snapshot.description === 'string' ? snapshot.description : null,
      startedAt,
      stepIndex: Number.isInteger(snapshot.stepIndex) ? snapshot.stepIndex : null,
      logUri: typeof snapshot.logUri === 'string' ? snapshot.logUri : null,
      status: status || 'running',
    })
  }
  return list
}

// Percorre os candidatos porque o app pode ter mais de um Language Server vivo
// e a porta muda a cada reinício; só troca a escolha quando um deles devolve o
// contexto desta conversa.
async function readContextUsage(convId) {
  const request = {
    conversation_id: convId,
    subscriber_id: `usage-hud-${process.pid}-${Math.random().toString(36).slice(2)}`,
    disable_rehydration: true,
    trajectory_verbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
    initial_steps_page_bounds: { start_index: 0, end_index_exclusive: 0 },
    initial_generator_metadatas_page_bounds: { start_index: 0, end_index_exclusive: 0 },
    initial_executor_metadatas_page_bounds: { start_index: 0, end_index_exclusive: 0 },
  }
  const payload = Buffer.from(JSON.stringify(request))
  const frame = Buffer.concat([
    Buffer.from([0, (payload.length >>> 24) & 255, (payload.length >>> 16) & 255, (payload.length >>> 8) & 255, payload.length & 255]),
    payload,
  ])

  for (const base of languageServerCandidates()) {
    try {
      const port = Number(new URL(base).port) || 0
      if (!port) continue
      const csrf = await languageServerCsrf(base)
      if (!csrf) continue

      const body = await connectFirstFrame(
        base,
        '/exa.language_server_pb.LanguageServerService/StreamAgentStateUpdates',
        frame,
        csrf,
      )
      const update = JSON.parse(body)?.update
      const usage = update?.contextWindowUsage
      const tasks = backgroundTaskList(update)
      const toNum = value => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value)
      const usedTokens = toNum(usage?.estimatedTokensUsed)
      const maxTokens = toNum(usage?.maxContextTokens)
      const validUsage =
        Boolean(usage) &&
        typeof usedTokens === 'number' &&
        Number.isFinite(usedTokens) &&
        usedTokens >= 0 &&
        typeof maxTokens === 'number' &&
        Number.isFinite(maxTokens) &&
        maxTokens > 0
      if (validUsage || tasks.length > 0) {
        baseCache.base = base
        baseCache.at = Date.now()
        return {
          tokens: validUsage ? usedTokens : null,
          window: validUsage ? maxTokens : null,
          groups: validUsage ? contextGroups(usage.tokenGroups) : [],
          tasks,
        }
      }
    } catch {
      continue
    }
  }
  forgetLanguageServer()
  return null
}

// Ferramentas MCP configuradas no app. Lê apenas os nomes dos servidores e os
// arquivos de schema; nunca devolve command/env (que podem conter token).
const mcpCache = { at: 0, value: [] }

function readMcpServers() {
  if (Date.now() - mcpCache.at < 30_000) return mcpCache.value
  const home = homeDir()
  const configPath = path.join(home, '.gemini', 'antigravity', 'mcp_config.json')
  let servers = []
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    servers = Object.keys(config.mcpServers || {})
  } catch {}

  const base = path.join(home, '.gemini', 'antigravity', 'mcp')
  const value = servers.map(server => {
    const candidates = [server, server.replace(/-/g, '_')]
    const dir = candidates.map(name => path.join(base, name)).find(candidate => fs.existsSync(candidate))
    const tools = []
    if (dir) {
      let entries = []
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {}
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue
        let bytes = 0
        try {
          bytes = fs.statSync(path.join(dir, entry.name)).size
        } catch {}
        tools.push({ name: entry.name.replace(/\.json$/i, ''), bytes })
      }
      tools.sort((a, b) => a.name.localeCompare(b.name))
    }
    return { server, tools }
  })

  mcpCache.value = value
  mcpCache.at = Date.now()
  return value
}

/* ---------------- parar subagente ---------------- */

async function languageServerBase() {
  return resolveLanguageServerBase()
}

async function resolveLanguageServerBase() {
  for (const base of languageServerCandidates()) {
    try {
      const port = Number(new URL(base).port) || 0
      if (!port) continue
      const csrf = await languageServerCsrf(base)
      if (!csrf) continue
      // Quando o token vem de ANTIGRAVITY_CSRF_TOKEN, ainda validamos que a
      // porta candidata está viva antes de guardar em cache.
      if (process.env.ANTIGRAVITY_CSRF_TOKEN) await request(port, '/')
      baseCache.base = base
      baseCache.at = Date.now()
      return base
    } catch {
      continue
    }
  }
  forgetLanguageServer()
  return null
}

async function languageServerCsrf(base) {
  if (process.env.ANTIGRAVITY_CSRF_TOKEN) return process.env.ANTIGRAVITY_CSRF_TOKEN
  const port = Number(new URL(base).port) || 0
  return port ? csrfFor(port) : null
}

function postRaw(base, pathname, body, contentType, csrf) {
  const target = new URL(pathname, `${base}/`)
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      path: target.pathname,
      method: 'POST',
      headers: {
        'Content-Type': contentType,
        'Content-Length': body.length,
        ...(csrf ? { 'x-codeium-csrf-token': csrf } : {}),
      },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.setTimeout(4000, () => { req.destroy(); reject(new Error('timeout')) })
    req.write(body)
    req.end()
  })
}

// CancelCascadeInvocation é o mesmo comando que a aba Overview usa no botão
// "Stop Subagent": encerra a invocação, mata tarefas em segundo plano e avisa o
// pai. O endpoint só aceita application/proto; JSON cai no parser de texto.
function cancelBody(cascadeId) {
  const id = Buffer.from(cascadeId, 'utf8')
  return Buffer.concat([Buffer.from([0x0a, id.length]), id, Buffer.from([0x10, 0x01, 0x18, 0x01])])
}

async function cancelCascade(cascadeId, locale = 'pt-BR') {
  const msg = getMessages(locale)
  const base = await languageServerBase()
  if (!base) return { ok: false, message: msg.errLsNotFound }
  const csrf = await languageServerCsrf(base)
  if (!csrf) return { ok: false, message: msg.errCsrfNotFound }

  try {
    const res = await postRaw(
      base,
      '/exa.language_server_pb.LanguageServerService/CancelCascadeInvocation',
      cancelBody(cascadeId),
      'application/proto',
      csrf,
    )
    if (res.status === 200) return { ok: true }
    // Alguns builds só expõem a parada da árvore; a resposta traz os ids parados.
    const fallback = await postRaw(
      base,
      '/exa.language_server_pb.LanguageServerService/ForceStopCascadeTree',
      Buffer.from(JSON.stringify({ conversation_id: cascadeId }), 'utf8'),
      'application/json',
      csrf,
    )
    if (fallback.status === 200) return { ok: true }
    return { ok: false, message: fallback.body || `HTTP ${res.status}` }
  } catch (err) {
    return { ok: false, message: err.message }
  }
}

/* ---------------- métricas ---------------- */

async function computeMetrics(targetConvId, locale = 'pt-BR') {
  const id = targetConvId || currentConversationId()
  const file = id ? transcriptPath(id) : null
  const raw = id ? modelFor(id) : null
  const reading = file ? contextFromSteps(parseSteps(readTail(file))) : contextFromSteps([])
  const live = id ? await fetchContextUsage(id) : null
  const fallback = file ? resolveContextWindow(raw, configuredWindowOptions()) : { window: null, source: null }
  // O frame pode trazer só as background tasks, sem contextWindowUsage: nesse
  // caso o contexto continua vindo do transcript, sem virar null.
  const liveTokens = live && typeof live.tokens === 'number' ? live.tokens : null
  const liveWindow = live && typeof live.window === 'number' ? live.window : null
  const tokens = liveTokens ?? reading.tokens
  const window = liveWindow ?? fallback.window
  const windowSource = liveWindow !== null ? 'language-server' : fallback.source
  const pct = contextPct(tokens, window)
  const summary = summaryFor(id)
  const [models, quotaSummaryData] = await Promise.all([modelConfigs(), quotaSummary()])
  const quotaBase = quotaSummaryReading(quotaSummaryData, raw, Date.now(), locale) ?? quotaReading(quotaFor(models, raw), Date.now(), locale)
  // `limits` diz quais janelas o plano expõe; o painel usa isso para não
  // oferecer (nem calcular) uma janela de 5h que o plano não tem.
  const limits = quotaLimits(quotaSummaryData)
  const quota = quotaBase && limits ? { ...quotaBase, limits } : quotaBase
  const model = splitModel(raw)

  return {
    conversationId: id,
    title: summary?.title?.trim() || promptTitle(file) || null,
    project: projectOf(summary?.workspace_uris),
    model: { raw, name: model.name, effort: model.effort, window },
    context: {
      tokens,
      input: reading.input,
      cache: reading.cache,
      output: reading.output,
      window,
      windowSource,
      pct,
      free: window !== null && tokens !== null ? Math.max(0, window - tokens) : null,
      groups: live?.groups ?? [],
      source: live ? 'language-server' : 'transcript',
    },
    mcp: readMcpServers(),
    quota,
    hasSession: Boolean(file),
    updatedAt: new Date().toISOString(),
  }
}

/* ---------------- atividade ---------------- */

function getSessionModel(conversationId) {
  if (!conversationId) return null
  if (!sessionModels.has(conversationId)) {
    sessionModels.set(conversationId, createActivityModel(conversationId))
  }
  return sessionModels.get(conversationId)
}

function savedActivity(convId) {
  const file = transcriptPath(convId)
  if (!file) return null
  const convDir = path.dirname(path.dirname(path.dirname(file)))
  const stateFile = path.join(convDir, '.system_generated', 'activity-state.json')
  try {
    // Estado gravado por uma execução anterior do app não vale: descreveria a
    // sessão de ontem no painel de hoje.
    if (fs.statSync(stateFile).mtimeMs < RUN_STARTED_AT) return null
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    return saved && saved.conversationId === convId ? saved : null
  } catch {
    return null
  }
}

function currentConversationId() {
  return latestConversationId(undefined, RUN_STARTED_AT)
}

function subagentsFor(convId, parentWindow, locale = 'pt-BR') {
  const now = Date.now()
  const list = childrenOf(convId)
    .map(row => childInfo(row, parentWindow, now, locale))
    // A aba Overview mostra só o que está vivo; um filho recém-terminado fica
    // na lista por dois minutos para o resultado não sumir de imediato.
    .filter(agent => agent.status === 'running' || (agent.lastSeenMs > 0 && now - agent.lastSeenMs < 120_000))
  list.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'running' ? -1 : 1
    return b.lastSeenMs - a.lastSeenMs
  })
  return list
}

const RECENT_TASK_MS = 10 * 60_000

function taskModel(raw, convId) {
  const info = modelInfo(raw)
  return info.name ? info : modelInfo(modelFor(convId))
}

// Tasks vivas vêm do Language Server (mesma lista da UI do app). O transcript
// só entra para o modelo que disparou cada task, o título quando o snapshot não
// traz um, e as que terminaram há pouco — assim o painel não inventa "running"
// para task que o app já esqueceu.
function tasksFor(convId, liveTasks, locale = 'pt-BR', now = Date.now()) {
  const msg = getMessages(locale)
  const index = convId ? taskIndex(convId) : new Map()
  const seen = new Set()
  const list = []

  for (const liveTask of liveTasks) {
    const meta = index.get(liveTask.id) ?? null
    const startedAtMs = parseDbTime(liveTask.startedAt) ?? meta?.startedAtMs ?? null
    list.push({
      id: liveTask.id,
      shortId: liveTask.id.split('/').pop() || liveTask.id,
      title: liveTask.title || meta?.title || msg.taskFallback,
      tool: liveTask.tool || 'run_command',
      status: 'running',
      startedAt: liveTask.startedAt || meta?.startedAt || null,
      startedAtMs,
      endedAt: null,
      endedAtMs: null,
      durationMs: startedAtMs === null ? null : Math.max(0, now - startedAtMs),
      model: taskModel(meta?.model, convId),
      logUri: liveTask.logUri,
    })
    seen.add(liveTask.id)
  }

  for (const meta of index.values()) {
    if (seen.has(meta.id) || !meta.endedAtMs) continue
    if (now - meta.endedAtMs > RECENT_TASK_MS) continue
    list.push({
      id: meta.id,
      shortId: meta.id.split('/').pop() || meta.id,
      title: meta.title || msg.taskFallback,
      tool: 'run_command',
      status: meta.status === 'cancelled' ? 'cancelled' : 'done',
      startedAt: meta.startedAt,
      startedAtMs: meta.startedAtMs,
      endedAt: meta.endedAt,
      endedAtMs: meta.endedAtMs,
      durationMs:
        meta.startedAtMs === null || meta.endedAtMs === null
          ? null
          : Math.max(0, meta.endedAtMs - meta.startedAtMs),
      model: taskModel(meta.model, convId),
      logUri: null,
    })
  }

  list.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'running' ? -1 : 1
    return (b.endedAtMs ?? b.startedAtMs ?? 0) - (a.endedAtMs ?? a.startedAtMs ?? 0)
  })
  return list
}

async function computeActivity(targetConvId, locale = 'pt-BR') {
  const msg = getMessages(locale)
  const acts = getActivityTexts(locale)
  const convId = targetConvId || currentConversationId()
  const model = getSessionModel(convId)
  let snap = model ? model.snapshot(locale) : null

  if ((!snap || snap.kind === 'idle') && convId) {
    const saved = savedActivity(convId)
    if (saved && model) snap = model.receive(saved.event, saved, locale)
  }

  const live = convId ? await fetchContextUsage(convId) : null
  const parentWindow = live?.window ?? (convId ? resolveContextWindow(modelFor(convId), configuredWindowOptions()).window : null)
  const subagents = subagentsFor(convId, parentWindow, locale)
  const tasks = tasksFor(convId, live?.tasks ?? [], locale)

  if (model && subagents.length > 0) {
    const runningCount = subagents.filter(agent => agent.status === 'running').length
    model.setSubagentsInfo(runningCount, subagents.length)
    snap = model.snapshot(locale)
  }

  if (!snap) {
    snap = {
      conversationId: convId || null,
      kind: 'idle',
      label: acts.idle.label,
      title: acts.idle.title,
      detail: convId ? acts.idle.detail : msg.noSessionConnected,
      activeCount: 0,
      lastEvent: 'none',
      hasError: false,
      stopped: true,
      fullyIdle: true,
      updatedAt: new Date().toISOString(),
    }
  }

  // A sessão pode estar em outro estado enquanto o subagente trabalha: nesse
  // caso o mascote mostra a coordenação, não o repouso.
  if (subagents.some(agent => agent.status === 'running') && snap.kind === 'idle') {
    const runningCount = subagents.filter(agent => agent.status === 'running').length
    snap = {
      ...snap,
      kind: 'agents',
      label: acts.agents.label,
      detail: msg.subagentsActive(runningCount, subagents.length),
    }
  }

  // O agente fica ocioso enquanto as tasks rodam em segundo plano; o detalhe
  // diz que elas existem, em vez de "aguardando sua próxima mensagem".
  const runningTasks = tasks.filter(task => task.status === 'running').length
  if (runningTasks > 0 && snap.kind === 'idle') {
    snap = { ...snap, detail: msg.tasksActive(runningTasks) }
  }

  return { ...snap, subagents, tasks }
}

/* ---------------- servidor ---------------- */

function writeServerInfo(port) {
  const home = homeDir()
  const payload = JSON.stringify(
    { host: '127.0.0.1', port, token: hostUiToken || null, hudToken, pid: process.pid },
    null,
    2,
  )

  const targets = [
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage-hud', 'usage_hud', 'data', 'server_info.json'),
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage_hud', 'usage_hud', 'data', 'server_info.json'),
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage_hud', 'data', 'server_info.json'),
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage-hud', 'data', 'server_info.json'),
  ]

  for (const target of targets) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, payload, 'utf8')
    } catch {}
  }
}

const reqPort = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.USAGE_HUD_PORT || '0', 10)
const scheduleToken = randomBytes(32).toString('hex')
const hostUiToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN || null
// Token da própria HUD: autentica mutações e libera CORS para a origem do painel
// quando o host não usa loopback. USAGE_HUD_TOKEN permite testes determinísticos.
const hudToken = hostUiToken || process.env.USAGE_HUD_TOKEN || randomBytes(32).toString('hex')

// Presença: o painel avisa quando o usuário interage com ele e o transcript da
// conversa mais recente indica uso do app. O agendamento usa isso para não
// abrir uma conversa enquanto o usuário já está trabalhando.
let uiPresenceAt = 0
let transcriptPresence = { at: 0, checkedAt: 0 }
function lastTranscriptAt() {
  const now = Date.now()
  if (now - transcriptPresence.checkedAt < 20_000) return transcriptPresence.at
  let at = 0
  try {
    const convId = latestConversationId(undefined, RUN_STARTED_AT)
    const file = convId ? transcriptPath(convId) : null
    if (file) at = fs.statSync(file).mtimeMs
  } catch {}
  transcriptPresence = { at, checkedAt: now }
  return at
}
function isUserIdle(idleMinutes) {
  const last = Math.max(uiPresenceAt, lastTranscriptAt())
  return Date.now() - last >= idleMinutes * 60_000
}

// A conversa programada é descartável: o host apaga do histórico assim que a
// resposta chega. É o mesmo RPC que a lista de conversas usa (deleteCascadeTrajectory).
// Sem Language Server (ou sem token) a conversa apenas continua listada.
async function deleteScheduledConversation(id) {
  if (!id) return false
  try {
    const base = await languageServerBase()
    if (!base) return false
    const csrf = await languageServerCsrf(base)
    if (!csrf) return false
    const res = await postRaw(
      base,
      '/exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory',
      Buffer.from(JSON.stringify({ cascade_id: id }), 'utf8'),
      'application/json',
      csrf,
    )
    if (res.status !== 200) return false
    sessionModels.delete(id)
    return true
  } catch {
    return false
  }
}

const schedule = createScheduledChat({
  file: path.join(process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || path.join(
    homeDir(), '.gemini', 'antigravity', 'sidecar_data', 'usage-hud', 'usage_hud', 'data',
  ), 'scheduled-chat.json'),
  getQuota: () => quotaSummary({ force: true, allowStale: false }),
  isUserIdle,
  deleteConversation: deleteScheduledConversation,
})

function checkSchedule() {
  schedule.tick().catch(err => console.error('[usage-hud] Scheduled chat check failed', err.code ?? err.name))
}

async function handleSchedule(req, res, isLocalhost) {
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(data))
  }
  const hasHostToken = hostUiToken && req.headers['x-sidecar-token'] === hostUiToken
  if (!isLocalhost || (!hasHostToken && req.headers['x-hud-schedule-token'] !== scheduleToken)) {
    return json(403, { error: 'forbidden' })
  }
  if (req.method === 'GET') return json(200, schedule.snapshot())
  if (req.method !== 'POST') return json(405, { error: 'method' })
  let body = ''
  try {
    for await (const chunk of req.setEncoding('utf8').iterator({ destroyOnReturn: false })) {
      body += chunk
      if (body.length > 32 * 1024) {
        req.resume()
        return json(413, { error: 'invalid' })
      }
    }
    const saved = schedule.save(JSON.parse(body))
    json(200, saved)
    checkSchedule()
  } catch (err) {
    json(err.code ? 500 : 400, { error: err.code ? 'storage' : err instanceof SyntaxError ? 'invalid' : err.message })
  }
}

function isLoopbackHostname(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
}

function isLoopbackOrigin(origin) {
  try {
    const url = new URL(origin)
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHostname(url.hostname)
  } catch {
    return false
  }
}

// Origens que um site comum não consegue forjar: loopback ou esquema próprio do
// host (sidecar:, vscode-webview: etc.). "null" e http(s) externos ficam de fora.
function isTrustedOrigin(origin) {
  try {
    const url = new URL(origin)
    if (url.protocol === 'http:' || url.protocol === 'https:') return isLoopbackHostname(url.hostname)
    return Boolean(url.protocol)
  } catch {
    return false
  }
}

// A origem do painel pode não ser loopback (webview com esquema próprio), mas
// nesse caso ela apresenta o token injetado no /ui.html.
function allowedCorsOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return null
  if (isTrustedOrigin(origin)) return origin
  if (req.headers['x-hud-token'] === hudToken) return origin
  return null
}

// Mutações: token da HUD, token do host ou origem confiável (loopback/ausente).
// Um navegador em outro site sempre manda Origin, então não passa sem token.
function isTrustedMutation(req) {
  if (req.headers['x-hud-token'] === hudToken) return true
  if (hostUiToken && req.headers['x-sidecar-token'] === hostUiToken) return true
  const origin = req.headers.origin
  return !origin || isTrustedOrigin(origin)
}

async function routeRequest(req, res) {
  let parsedUrl
  try {
    // Base fixa: o header Host nunca é usado para montar a URL (evita crash e rebinding).
    parsedUrl = new URL(req.url || '/', 'http://127.0.0.1')
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'bad request' }))
    return
  }
  const pathname = parsedUrl.pathname
  const convId = parsedUrl.searchParams.get('convId') || parsedUrl.searchParams.get('conversationId') || null
  const isLocalhost =
    req.socket.remoteAddress === '127.0.0.1' ||
    req.socket.remoteAddress === '::1' ||
    req.socket.remoteAddress === '::ffff:127.0.0.1'

  const corsOrigin = allowedCorsOrigin(req)
  if (corsOrigin) {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin)
    res.setHeader('Vary', 'Origin')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token, X-HUD-Client, X-HUD-Schedule-Token, X-HUD-Token')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  if (pathname === '/' || pathname === '/ui.html') {
    // Keep the settings token private even when another web origin can reach localhost.
    res.removeHeader('Access-Control-Allow-Origin')
    res.removeHeader('Vary')
    const isLoopbackHost = /^((localhost|127\.0\.0\.1)|\[::1\])(?::\d+)?$/i.test(req.headers.host || '')
    const uiPath = path.join(__dirname, 'ui.html')
    if (fs.existsSync(uiPath)) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      })
      const html = fs.readFileSync(uiPath, 'utf8')
      const trustHost = isLocalhost && isLoopbackHost
      res.end(
        html
          .replace('content="__HUD_SCHEDULE_TOKEN__"', `content="${trustHost ? scheduleToken : ''}"`)
          .replace('content="__HUD_TOKEN__"', `content="${trustHost ? hudToken : ''}"`),
      )
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('ui.html not found')
    }
    return
  }

  if (pathname === '/preload.js') {
    const preload = path.join(homeDir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
    if (fs.existsSync(preload)) {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
      res.end(fs.readFileSync(preload, 'utf8'))
    } else {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
      res.end('// preload bridge stub\n')
    }
    return
  }

  if (pathname === '/api/config') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    })
    res.end(JSON.stringify({ defaultLang: configuredDefaultLocale(), platform: process.platform }))
    return
  }

  if (pathname === '/api/scheduled-chat') return handleSchedule(req, res, isLocalhost)

  // Heartbeat de presença da HUD: qualquer interação do usuário com o painel
  // conta como atividade e adia o disparo automático das conversas.
  if (pathname === '/api/presence' && req.method === 'POST') {
    if (!isLocalhost || !isTrustedMutation(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Forbidden' }))
      return
    }
    uiPresenceAt = Date.now()
    res.writeHead(204)
    res.end()
    return
  }

  if (pathname === '/api/stats') {
    try {
      const locale = resolveLocale(parsedUrl)
      const stats = await computeMetrics(convId, locale)
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      })
      res.end(JSON.stringify(stats))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: err.message }))
    }
    return
  }

  if (pathname === '/api/activity') {
    try {
      const locale = resolveLocale(parsedUrl)
      const activity = await computeActivity(convId, locale)
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      })
      res.end(JSON.stringify(activity))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: err.message }))
    }
    return
  }

  if (pathname === '/api/event' && req.method === 'POST') {
    if (!isLocalhost || !isTrustedMutation(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Forbidden' }))
      return
    }

    let body = ''
    req.on('data', chunk => {
      body += chunk
      if (body.length > 512 * 1024) req.destroy()
    })

    req.on('end', () => {
      try {
        const payload = JSON.parse(body)
        if (payload && payload.conversationId && payload.event) {
          getSessionModel(payload.conversationId)?.receive(payload.event, payload)
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: err.message }))
      }
    })
    return
  }

  // Botão "Parar subagente": mesma primitiva da aba Overview.
  if (pathname === '/api/subagents/stop' && req.method === 'POST') {
    if (!isLocalhost || !isTrustedMutation(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Forbidden' }))
      return
    }

    let body = ''
    req.on('data', chunk => {
      body += chunk
      if (body.length > 64 * 1024) req.destroy()
    })
    req.on('end', async () => {
      try {
        const data = JSON.parse(body || '{}')
        const locale = resolveLocale(parsedUrl, typeof data.lang === 'string' ? data.lang : null)
        const msg = getMessages(locale)
        const parent = typeof data.conversationId === 'string' ? data.conversationId : ''
        const agentId = typeof data.agentId === 'string' ? data.agentId : ''
        if (!parent || !agentId) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, message: msg.errStopParamsRequired }))
          return
        }

        const belongs = childrenOf(parent).some(row => row.conversation_id === agentId)
        if (!belongs) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, message: msg.errForeignSubagent }))
          return
        }

        const result = await cancelCascade(agentId, locale)
        if (!result.ok) {
          res.writeHead(502, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, status: 'failed', message: result.message }))
          return
        }

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, agentId }))
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, status: 'failed', message: err.message }))
      }
    })
    return
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' })
  res.end('Not Found')
}

// Um handler async que rejeita derrubaria o processo (o Node trata rejeição não
// tratada como fatal). Qualquer falha de rota vira 500 e o painel continua vivo.
function handleRequest(req, res) {
  routeRequest(req, res).catch(err => {
    console.error('[usage-hud] request failed:', err?.code ?? err?.name ?? 'error')
    if (res.headersSent) {
      res.destroy()
      return
    }
    try {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'internal' }))
    } catch {}
  })
}

const server = http.createServer(handleRequest)
const extraServers = []

server.listen(reqPort, '127.0.0.1', () => {
  const address = server.address()
  const port = address.port
  console.log(`[usage-hud sidecar] listening on http://127.0.0.1:${port}`)
  if (process.env.USAGE_HUD_NO_INFO !== '1') writeServerInfo(port)
})

const scheduleTimer = setInterval(checkSchedule, 2_000)
checkSchedule()

// O host escolhe uma porta entre algumas; manter as antigas evita que uma aba
// aberta antes da troca fique sem resposta.
if (process.env.USAGE_HUD_NO_INFO !== '1') {
  for (const port of [53805, 65018, 65254, 59944, 59005, 59314, 58601, 55869, 52041, 57986, 58255]) {
    try {
      const extraServer = http.createServer(handleRequest)
      extraServer.listen(port, '127.0.0.1').on('error', () => {})
      extraServers.push(extraServer)
    } catch {}
  }
}

function shutdown() {
  clearInterval(scheduleTimer)
  for (const extra of extraServers) {
    try { extra.close() } catch {}
  }
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1500).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
