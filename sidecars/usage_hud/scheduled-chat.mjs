import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { parseSteps, readTail, transcriptPath } from './metrics.mjs'

const MINUTE = 60_000
const WINDOWS = ['5h', 'weekly']
const TYPES = ['daily', 'reset']
const MAX_TRIGGERS = 12
const PROMPTS = [
  'Reply with only OK. Do not use tools.',
  'Reply with only Hello. Do not use tools.',
  'Reply with only Ready. Do not use tools.',
]
// A conversa é só para "acordar" a cota: o modelo mais barato com o menor
// esforço de raciocínio gasta o mínimo possível. O alias do CLI cobre builds
// que ainda não listam esse id.
const SCHEDULE_MODEL = 'gemini-4-hydrogen-low'
const FALLBACK_MODEL = 'flash_lite'
const QUOTA_ERROR = /resource.exhausted|(?:quota|rate|usage|capacity)[ _-]?limit|model.capacity.exhausted|\bquota\b.{0,60}\b(?:exhausted|exceeded|insufficient|depleted)\b|\b(?:exhausted|exceeded|insufficient|out of|no remaining)\b.{0,60}\bquota\b|\b(?:too many requests|(?:http|status(?: code)?)\s*[:=]?\s*429)\b/i
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const TRIGGER_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i

// Cada gatilho guarda apenas o que lhe é próprio; prompt e política de novas
// tentativas são compartilhados para não multiplicar campos na interface.
const DEFAULTS = {
  enabled: false, timeZone: null, prompt: '', maxRetries: 3, retryDelaySeconds: 300,
  onlyWhenIdle: true, idleMinutes: 5, onlyWhenFresh: true, weeklyMinPercent: 0, triggers: [],
}

const clocks = new Map()
function localClock(timeZone) {
  let clock = clocks.get(timeZone)
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    clocks.set(timeZone, clock)
  }
  return clock
}

function clockParts(clock, at) {
  return Object.fromEntries(clock.formatToParts(at).map(part => [part.type, part.value]))
}

function zoneOffset(clock, at) {
  const parts = clockParts(clock, at)
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute) - Math.floor(at / MINUTE) * MINUTE
}

// Relógio de parede (data + HH:MM no fuso) convertido para epoch. O desvio é
// conferido uma segunda vez para atravessar mudanças de horário de verão.
function zonedEpoch(date, time, clock) {
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  const offset = zoneOffset(clock, wall)
  let at = wall - offset
  const corrected = zoneOffset(clock, at)
  return corrected === offset ? at : wall - corrected
}

function nextDailyAt(times, timeZone, at) {
  if (!Array.isArray(times) || !times.length || !timeZone) return null
  const clock = localClock(timeZone)
  const parts = clockParts(clock, at)
  const today = `${parts.year}-${parts.month}-${parts.day}`
  const nowTime = `${parts.hour}:${parts.minute}`
  const [year, month, day] = today.split('-').map(Number)
  const tomorrow = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
  let next = null
  for (const time of times) {
    let candidate = zonedEpoch(time >= nowTime ? today : tomorrow, time, clock)
    // O minuto corrente ainda conta como "agora": o gatilho acabou de disparar.
    if (candidate + MINUTE <= at) candidate = zonedEpoch(tomorrow, time, clock)
    if (next === null || candidate < next) next = candidate
  }
  return next
}

function normalizeTimes(times) {
  if (!Array.isArray(times) || times.length > 48) throw new Error('times')
  for (const time of times) {
    if (typeof time !== 'string' || !TIME.test(time)) throw new Error('times')
  }
  return [...new Set(times)].sort()
}

function normalizeTrigger(raw, index) {
  if (!raw || typeof raw !== 'object' || !TYPES.includes(raw.type)) throw new Error('triggers')
  if (typeof raw.enabled !== 'boolean') throw new Error('triggers')
  const rawId = typeof raw.id === 'string' ? raw.id.trim() : ''
  const id = TRIGGER_ID.test(rawId) ? rawId : `${raw.type}-${index + 1}`
  if (raw.type === 'reset') {
    const windows = raw.windows === undefined ? WINDOWS : raw.windows
    if (!Array.isArray(windows) || !windows.length || windows.some(window => !WINDOWS.includes(window))) {
      throw new Error('windows')
    }
    return { id, type: 'reset', enabled: raw.enabled, times: [], windows: WINDOWS.filter(window => windows.includes(window)) }
  }
  const times = normalizeTimes(raw.times ?? [])
  if (raw.enabled && !times.length) throw new Error('times')
  return { id, type: 'daily', enabled: raw.enabled, times, windows: [] }
}

// Formato anterior: { mode: 'daily' | 'reset', times: [...] } sem lista de
// gatilhos. A migração mantém a configuração salva funcionando após a atualização.
function legacyTrigger(input) {
  if (!['daily', 'reset'].includes(input?.mode)) throw new Error('invalid')
  const times = normalizeTimes(input.times ?? [])
  if (input.mode === 'reset') {
    return normalizeTrigger({ id: 'reset-1', type: 'reset', enabled: input.enabled, windows: WINDOWS }, 0)
  }
  return normalizeTrigger({
    id: 'daily-1', type: 'daily', enabled: Boolean(input.enabled) || times.length > 0, times,
  }, 0)
}

function normalizeTriggers(input) {
  if (!Array.isArray(input?.triggers)) return [legacyTrigger(input)]
  if (input.triggers.length > MAX_TRIGGERS) throw new Error('triggers')
  const triggers = input.triggers.map(normalizeTrigger)
  const seen = new Set()
  for (const trigger of triggers) {
    let id = trigger.id
    for (let suffix = 2; seen.has(id); suffix++) id = `${trigger.id}-${suffix}`
    seen.add(id)
    trigger.id = id
  }
  if (triggers.filter(trigger => trigger.type === 'reset').length > 1) throw new Error('triggers')
  return triggers
}

export function validateSchedule(input) {
  const { enabled, timeZone, prompt, maxRetries, retryDelaySeconds } = input ?? {}
  if (typeof enabled !== 'boolean') throw new Error('invalid')
  const triggers = normalizeTriggers(input)
  try {
    if (typeof timeZone !== 'string' || !timeZone) throw new Error()
    localClock(timeZone)
  } catch { throw new Error('timeZone') }
  if (typeof prompt !== 'string' || prompt.length > 4000 || prompt.includes('\0')) throw new Error('prompt')
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 20 ||
      !Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 1 || retryDelaySeconds > 86_400) throw new Error('retry')
  // Configurações antigas não têm estes campos: o padrão é "só quando ocioso".
  const onlyWhenIdle = input?.onlyWhenIdle === undefined ? true : input.onlyWhenIdle
  const idleMinutes = input?.idleMinutes === undefined ? 5 : input.idleMinutes
  if (typeof onlyWhenIdle !== 'boolean') throw new Error('idle')
  if (!Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 120) throw new Error('idle')
  const onlyWhenFresh = input?.onlyWhenFresh === undefined ? true : input.onlyWhenFresh
  if (typeof onlyWhenFresh !== 'boolean') throw new Error('fresh')
  const weeklyMinPercent = input?.weeklyMinPercent === undefined ? 0 : input.weeklyMinPercent
  if (!Number.isInteger(weeklyMinPercent) || weeklyMinPercent < 0 || weeklyMinPercent > 100) {
    throw new Error('weekly')
  }
  return {
    enabled, timeZone, prompt: prompt.trim(), maxRetries, retryDelaySeconds,
    onlyWhenIdle, idleMinutes, onlyWhenFresh, weeklyMinPercent, triggers,
  }
}

function geminiBuckets(summary) {
  const group = summary?.groups?.find(item => /gemini models/i.test(item?.displayName ?? ''))
  return group?.buckets?.filter(bucket => WINDOWS.includes(bucket?.window)) ?? []
}

function isGeminiQuotaEmpty(summary, now) {
  return geminiBuckets(summary).some(bucket => {
    const reset = Date.parse(bucket.resetTime)
    return bucket.disabled !== true && typeof bucket.remainingFraction === 'number' &&
      bucket.remainingFraction <= 0 && (!Number.isFinite(reset) || reset > now)
  })
}

// A janela de 5h só está "zerada" quando faltam 5h para o reset. Se o contador
// já começou, alguém está consumindo a cota e a conversa programada só gastaria
// saldo à toa. A tolerância cobre o arredondamento do host e o intervalo entre a
// leitura da cota e o disparo.
const FIVE_HOUR_MS = 5 * 60 * 60 * 1000
const FRESH_TOLERANCE_MS = 2 * 60 * 1000
function isFiveHourWindowRunning(summary, now) {
  const bucket = geminiBuckets(summary).find(item => item.window === '5h')
  if (!bucket || !bucket.resetTime) return false
  const reset = Date.parse(bucket.resetTime)
  if (!Number.isFinite(reset)) return false
  // Janela encerrada (ou nunca iniciada): a próxima começa no próximo uso.
  if (reset <= now) return false
  return reset - now < FIVE_HOUR_MS - FRESH_TOLERANCE_MS
}

// Piso da cota semanal: abaixo dele a conversa programada não roda. Sem bucket
// semanal (planos que não expõem essa janela) nada é bloqueado.
function isWeeklyBelowFloor(summary, minPercent, now) {
  if (!minPercent) return false
  const bucket = geminiBuckets(summary).find(item => item.window === 'weekly')
  if (!bucket || typeof bucket.remainingFraction !== 'number') return false
  // Janela já renovada (reset no passado) conta como 100%, como no painel.
  const reset = Date.parse(bucket.resetTime)
  if (Number.isFinite(reset) && reset <= now) return false
  return bucket.remainingFraction * 100 < minPercent
}

export function startScheduledConversation(prompt, model = SCHEDULE_MODEL) {
  // On Windows the host supplies its native executable; passing a custom prompt
  // through the .bat wrapper would let cmd.exe interpret shell metacharacters.
  const native = process.env.ANTIGRAVITY_AGENTAPI_EXE
  if (!native && process.platform === 'win32') return Promise.resolve({ status: 'unavailable' })
  const args = [...(native ? ['agentapi'] : []), 'new-conversation', `--model=${model}`,
    '--title=UsageHUD scheduled chat', '--', prompt]
  return new Promise(resolve => {
    execFile(native || 'agentapi', args, {
      windowsHide: true, timeout: 30_000, maxBuffer: 128 * 1024,
    }, (err, stdout, stderr) => {
      let result
      try { result = JSON.parse(stdout) } catch {}
      const response = result?.response ?? result
      const id = response?.newConversation?.conversationId ?? response?.conversationId ?? response?.cascadeId
      const failure = result?.error ?? response?.error
      const errorText = failure ? JSON.stringify(failure) : (err ? stdout + stderr : '')
      if (QUOTA_ERROR.test(errorText)) {
        resolve({ status: 'quota' })
      } else if (/ANTIGRAVITY_PROJECT_ID|(?:no|missing) project ID|project ID (?:is required|not set)/i.test(errorText)) {
        resolve({ status: 'project' })
      } else if (failure || err) {
        resolve({ status: err?.code === 'ENOENT' ? 'unavailable' : err?.killed ? 'unconfirmed' : 'failed', errorText })
      } else if (typeof id === 'string' && UUID.test(id)) {
        resolve({ status: 'submitted', id })
      } else {
        resolve({ status: 'unconfirmed' })
      }
    })
  }).then(result => {
    // Builds antigos podem não conhecer o modelo mais barato; o alias do CLI
    // ainda abre a conversa. Só vale para falha de validação (nada foi criado).
    if (result.status === 'failed' && model !== FALLBACK_MODEL && /model/i.test(result.errorText ?? '')) {
      return startScheduledConversation(prompt, FALLBACK_MODEL)
    }
    const { errorText, ...rest } = result
    return rest
  })
}

function conversationOutcome(id) {
  const file = transcriptPath(id)
  if (!file) return null
  for (const step of parseSteps(readTail(file, 64 * 1024))) {
    if (step.type === 'ERROR_MESSAGE') {
      return QUOTA_ERROR.test(JSON.stringify([step.error, step.content])) ? 'quota' : 'failed'
    }
    if (step.type === 'PLANNER_RESPONSE' && (step.content || Number(step.output_tokens) > 0)) return 'sent'
  }
  return null
}

export function createScheduledChat({ file, getQuota, now = Date.now,
  startConversation = startScheduledConversation, readOutcome = conversationOutcome,
  isUserIdle = () => true, deleteConversation = null }) {
  let state = {
    settings: DEFAULTS, enabledAt: 0, daily: {}, resets: {}, handledResets: {},
    queue: [], last: null, lastBy: {}, since: {},
  }
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    const settings = validateSchedule(saved.settings)
    if (!Array.isArray(saved.queue)) throw new Error('invalid state')
    state = {
      ...state, ...saved, settings,
      daily: saved.daily ?? {}, resets: saved.resets ?? {}, handledResets: saved.handledResets ?? {},
      lastBy: saved.lastBy ?? {}, since: saved.since ?? {},
    }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[usage-hud] Unable to read scheduled chat settings', err.code ?? err.name)
  }
  if (state.settings.enabled && !state.enabledAt) state.enabledAt = now()
  let clock = localClock(state.settings.timeZone ?? 'UTC')
  let nextQuotaRead = 0
  let ticking = false
  const persist = updated => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temporary, JSON.stringify(updated), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temporary, file)
    state = updated
  }
  const snapshot = () => {
    const at = now()
    const next = {}
    const quota = {}
    for (const trigger of state.settings.triggers) {
      let upcoming = null
      if (trigger.enabled) {
        if (trigger.type === 'daily') {
          upcoming = nextDailyAt(trigger.times, state.settings.timeZone, at)
        } else {
          for (const window of trigger.windows) {
            const boundary = state.resets[`${trigger.id}|${window}`]
            if (!Number.isFinite(boundary) || boundary <= at) continue
            if (!Number.isFinite(quota[window]) || boundary < quota[window]) quota[window] = boundary
            if (upcoming === null || boundary < upcoming) upcoming = boundary
          }
        }
        for (const job of state.queue) {
          if (job.triggerId !== trigger.id || job.phase !== 'ready') continue
          // Um trabalho vencido conta como "agora" em vez de pular para o dia seguinte.
          const when = Math.max(job.at, at)
          if (upcoming === null || when < upcoming) upcoming = when
        }
      }
      next[trigger.id] = upcoming
    }
    return {
      settings: state.settings, pending: state.queue[0]?.at ?? null,
      last: state.last, lastBy: state.lastBy, next, quota,
    }
  }
  const save = input => {
    const settings = validateSchedule(input)
    if (JSON.stringify(settings) === JSON.stringify(state.settings)) return snapshot()
    const at = now()
    const masterChanged = settings.enabled !== state.settings.enabled
    const previous = new Map(state.settings.triggers.map(trigger => [trigger.id, trigger]))
    const since = {}
    for (const trigger of settings.triggers) {
      if (trigger.type !== 'reset') continue
      const before = previous.get(trigger.id)
      const unchanged = !masterChanged && before && before.type === 'reset' &&
        before.enabled === trigger.enabled && before.windows.join() === trigger.windows.join()
      since[trigger.id] = unchanged ? (state.since?.[trigger.id] ?? state.enabledAt) : at
    }
    const active = settings.triggers.filter(trigger => trigger.enabled)
    const activeIds = new Set(active.map(trigger => trigger.id))
    const resetKeys = new Set(active.filter(trigger => trigger.type === 'reset')
      .flatMap(trigger => trigger.windows.map(window => `${trigger.id}|${window}`)))
    const triggersById = new Map(settings.triggers.map(trigger => [trigger.id, trigger]))
    const keepDaily = key => {
      const trigger = triggersById.get(key.split('|')[0])
      return Boolean(trigger && trigger.enabled && trigger.type === 'daily')
    }
    const keepReset = key => resetKeys.has(key)
    const queue = settings.enabled
      ? state.queue.filter(job => !job.triggerId || activeIds.has(job.triggerId))
      : []
    persist({
      ...state,
      settings,
      enabledAt: masterChanged || !state.enabledAt ? at : state.enabledAt,
      since,
      daily: Object.fromEntries(Object.entries(state.daily).filter(([key]) => keepDaily(key))),
      resets: Object.fromEntries(Object.entries(state.resets).filter(([key]) => keepReset(key))),
      handledResets: Object.fromEntries(Object.entries(state.handledResets).filter(([key]) => keepReset(key))),
      queue,
      lastBy: Object.fromEntries(Object.entries(state.lastBy).filter(([id]) => triggersById.has(id))),
    })
    clock = localClock(settings.timeZone)
    nextQuotaRead = 0
    return snapshot()
  }

  function enqueue(updated, at, trigger) {
    // Um único horário gera uma única conversa, mesmo com gatilhos coincidentes.
    if (updated.queue.some(job => job.at === at)) return
    const { prompt, maxRetries, retryDelaySeconds } = updated.settings
    updated.queue.push({
      triggerId: trigger.id, phase: 'ready', at,
      prompt: prompt || PROMPTS[Math.floor(Math.random() * PROMPTS.length)],
      retries: 0, maxRetries, retryDelaySeconds,
    })
    if (updated.queue[0].phase === 'ready') updated.queue.sort((a, b) => a.at - b.at)
  }

  function discoverDaily(updated, at) {
    const parts = clockParts(clock, at)
    const date = `${parts.year}-${parts.month}-${parts.day}`
    const time = `${parts.hour}:${parts.minute}`
    for (const trigger of updated.settings.triggers) {
      if (!trigger.enabled || trigger.type !== 'daily' || !trigger.times.includes(time)) continue
      const key = `${trigger.id}|${time}`
      if ((updated.daily[key] ?? '') >= date) continue
      updated.daily[key] = date
      enqueue(updated, at, trigger)
    }
  }

  function discoverResets(updated, at, summary) {
    // Limites conhecidos são preservados quando o host ainda não atualizou. Um
    // horário do ciclo anterior não pode enfileirar outra conversa.
    for (const trigger of updated.settings.triggers) {
      if (!trigger.enabled || trigger.type !== 'reset') continue
      const since = updated.since[trigger.id] ?? updated.enabledAt
      const due = new Set()
      for (const window of trigger.windows) {
        const boundary = updated.resets[`${trigger.id}|${window}`]
        if (boundary && boundary <= at) due.add(window)
      }
      for (const bucket of geminiBuckets(summary)) {
        const window = bucket.window
        if (!trigger.windows.includes(window)) continue
        const key = `${trigger.id}|${window}`
        if (bucket.disabled === true) {
          due.delete(window)
          delete updated.resets[key]
          continue
        }
        const reset = Date.parse(bucket.resetTime)
        if (!Number.isFinite(reset) || reset <= (updated.handledResets[key] ?? 0)) continue
        if (reset <= at) {
          if (reset >= since && at - reset < MINUTE) {
            updated.resets[key] = reset
            due.add(window)
          }
        } else if (!due.has(window)) {
          updated.resets[key] = reset
        }
      }
      if (!due.size) continue
      for (const window of due) {
        const key = `${trigger.id}|${window}`
        updated.handledResets[key] = updated.resets[key]
        delete updated.resets[key]
      }
      enqueue(updated, at, trigger)
    }
  }

  function finish(job, status) {
    if (state.queue[0] !== job) return
    const at = now()
    const queue = state.queue.slice(1)
    const retry = status === 'quota' && job.retries < job.maxRetries
    if (retry) {
      const { id, deadline, ...pending } = job
      queue.push({ ...pending, phase: 'ready', at: at + job.retryDelaySeconds * 1000, retries: job.retries + 1 })
      queue.sort((a, b) => a.at - b.at)
    }
    const last = { status: retry ? 'retrying' : status, at, attempt: job.retries + 1 }
    const lastBy = job.triggerId ? { ...state.lastBy, [job.triggerId]: last } : state.lastBy
    persist({ ...state, queue, last, lastBy })
    // A conversa programada é descartável: assim que a resposta chega, o host
    // apaga a conversa para ela não aparecer no histórico.
    if (status === 'sent' && job.id && deleteConversation) {
      Promise.resolve(deleteConversation(job.id)).catch(() => { })
    }
  }

  // O usuário já está usando o app: não faz sentido abrir outra conversa para
  // "acordar" a cota. A ocorrência é consumida e registrada como ignorada.
  function skip(job, status) {
    if (state.queue[0] !== job) return
    const at = now()
    const last = { status, at, attempt: job.retries + 1 }
    const lastBy = job.triggerId ? { ...state.lastBy, [job.triggerId]: last } : state.lastBy
    persist({ ...state, queue: state.queue.slice(1), last, lastBy })
  }

  async function tick() {
    if (ticking || !state.settings.enabled) return
    ticking = true
    try {
      const at = now()
      const observedSettings = state.settings
      const watchesReset = observedSettings.triggers.some(trigger => trigger.enabled && trigger.type === 'reset')
      let freshQuota
      if (watchesReset && at >= nextQuotaRead) {
        freshQuota = await getQuota()
        nextQuotaRead = now() + 30_000
        if (observedSettings !== state.settings) return
      }
      const updated = { ...state, daily: { ...state.daily }, resets: { ...state.resets },
        handledResets: { ...state.handledResets }, queue: [...state.queue], lastBy: { ...state.lastBy },
        since: { ...state.since } }
      discoverDaily(updated, now())
      if (watchesReset) discoverResets(updated, now(), freshQuota)
      if (JSON.stringify(updated) !== JSON.stringify(state)) persist(updated)

      const job = state.queue[0]
      if (!job || job.at > now()) return
      if (job.phase === 'launching') {
        // The previous process may have sent the prompt before it stopped.
        finish(job, 'unconfirmed')
      } else if (job.phase === 'submitted') {
        const outcome = readOutcome(job.id)
        if (outcome || now() >= job.deadline) finish(job, outcome ?? 'unconfirmed')
      } else {
        // A primeira tentativa respeita a presença do usuário; novas tentativas
        // da mesma ocorrência seguem em frente (a atividade seria a nossa).
        if (job.retries === 0 && state.settings.onlyWhenIdle &&
            !isUserIdle(state.settings.idleMinutes)) {
          skip(job, 'active')
          return
        }
        const quota = freshQuota === undefined ? await getQuota() : freshQuota
        if (state.queue[0] !== job) return
        if (isGeminiQuotaEmpty(quota, now())) {
          finish(job, 'quota')
          return
        }
        // Piso da cota semanal vale para qualquer tentativa: uma nova tentativa
        // também gastaria a cota que o usuário pediu para preservar.
        if (isWeeklyBelowFloor(quota, state.settings.weeklyMinPercent, now())) {
          skip(job, 'weekly')
          return
        }
        // Só o gatilho de horário respeita a janela: o de reset dispara no
        // próprio limite, quando a contagem acabou de reiniciar.
        const trigger = state.settings.triggers.find(item => item.id === job.triggerId)
        if (job.retries === 0 && trigger?.type === 'daily' && state.settings.onlyWhenFresh &&
            isFiveHourWindowRunning(quota, now())) {
          skip(job, 'window')
          return
        }
        const launching = { ...job, phase: 'launching' }
        persist({ ...state, queue: [launching, ...state.queue.slice(1)] })
        const result = await startConversation(job.prompt)
        if (state.queue[0] !== launching) return
        if (result.status === 'submitted') {
          const submitted = { ...launching, phase: 'submitted', id: result.id, deadline: now() + 120_000 }
          persist({ ...state, queue: [submitted, ...state.queue.slice(1)] })
        } else finish(launching, result.status)
      }
    } finally {
      ticking = false
    }
  }
  return { snapshot, save, tick }
}
