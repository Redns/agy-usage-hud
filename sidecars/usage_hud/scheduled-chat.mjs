import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { parseSteps, readTail, transcriptPath } from './metrics.mjs'

const MINUTE = 60_000
const WINDOWS = ['5h', 'weekly']
const PROMPTS = [
  'Reply with only OK. Do not use tools.',
  'Reply with only Hello. Do not use tools.',
  'Reply with only Ready. Do not use tools.',
]
const QUOTA_ERROR = /resource.exhausted|(?:quota|rate|usage|capacity)[ _-]?limit|model.capacity.exhausted|\bquota\b.{0,60}\b(?:exhausted|exceeded|insufficient|depleted)\b|\b(?:exhausted|exceeded|insufficient|out of|no remaining)\b.{0,60}\bquota\b|\b(?:too many requests|(?:http|status(?: code)?)\s*[:=]?\s*429)\b/i
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

const DEFAULTS = {
  enabled: false, mode: 'daily', times: [], timeZone: null, prompt: '', maxRetries: 3, retryDelaySeconds: 300,
}

export function validateSchedule(input) {
  const { enabled, mode, times, timeZone, prompt, maxRetries, retryDelaySeconds } = input ?? {}
  if (typeof enabled !== 'boolean' || !['daily', 'reset'].includes(mode)) throw new Error('invalid')
  if (!Array.isArray(times) || times.length > 48 || times.some(time => typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw new Error('times')
  }
  if (enabled && mode === 'daily' && !times.length) throw new Error('times')
  try {
    if (typeof timeZone !== 'string' || !timeZone) throw new Error()
    localClock(timeZone)
  } catch { throw new Error('timeZone') }
  if (typeof prompt !== 'string' || prompt.length > 4000 || prompt.includes('\0')) throw new Error('prompt')
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 20 ||
      !Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 1 || retryDelaySeconds > 86_400) throw new Error('retry')
  return { enabled, mode, times: [...new Set(times)].sort(), timeZone, prompt: prompt.trim(), maxRetries, retryDelaySeconds }
}

function localClock(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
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

export function startScheduledConversation(prompt) {
  // On Windows the host supplies its native executable; passing a custom prompt
  // through the .bat wrapper would let cmd.exe interpret shell metacharacters.
  const native = process.env.ANTIGRAVITY_AGENTAPI_EXE
  if (!native && process.platform === 'win32') return Promise.resolve({ status: 'unavailable' })
  const args = [...(native ? ['agentapi'] : []), 'new-conversation', '--model=flash',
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
        resolve({ status: err?.code === 'ENOENT' ? 'unavailable' : err?.killed ? 'unconfirmed' : 'failed' })
      } else if (typeof id === 'string' && UUID.test(id)) {
        resolve({ status: 'submitted', id })
      } else {
        resolve({ status: 'unconfirmed' })
      }
    })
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
  startConversation = startScheduledConversation, readOutcome = conversationOutcome }) {
  let state = {
    settings: DEFAULTS, enabledAt: 0, daily: {}, resets: {}, handledResets: {}, queue: [], last: null,
  }
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    const settings = validateSchedule(saved.settings)
    if (!Array.isArray(saved.queue)) throw new Error('invalid state')
    state = { ...state, ...saved, settings }
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[usage-hud] Unable to read scheduled chat settings', err.code ?? err.name)
  }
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
  const snapshot = () => ({
    settings: state.settings,
    pending: state.queue[0]?.at ?? null,
    last: state.last,
  })
  const save = input => {
    const settings = validateSchedule(input)
    if (JSON.stringify(settings) === JSON.stringify(state.settings)) return snapshot()
    const monitoringChanged = settings.enabled !== state.settings.enabled || settings.mode !== state.settings.mode
    persist({
      ...state,
      settings,
      enabledAt: monitoringChanged ? now() : state.enabledAt,
      resets: monitoringChanged ? {} : state.resets,
      queue: settings.enabled && !monitoringChanged ? state.queue : [],
    })
    clock = localClock(settings.timeZone)
    nextQuotaRead = 0
    return snapshot()
  }

  function enqueue(updated, at) {
    const { prompt, maxRetries, retryDelaySeconds } = updated.settings
    updated.queue.push({
      phase: 'ready', at, prompt: prompt || PROMPTS[Math.floor(Math.random() * PROMPTS.length)],
      retries: 0, maxRetries, retryDelaySeconds,
    })
    if (updated.queue[0].phase === 'ready') updated.queue.sort((a, b) => a.at - b.at)
  }

  function discoverDaily(updated, at) {
    const parts = Object.fromEntries(clock.formatToParts(at).map(part => [part.type, part.value]))
    const date = `${parts.year}-${parts.month}-${parts.day}`
    const time = `${parts.hour}:${parts.minute}`
    if (!updated.settings.times.includes(time) || (updated.daily[time] ?? '') >= date) return
    updated.daily[time] = date
    enqueue(updated, at)
  }

  function discoverResets(updated, at, summary) {
    // Preserve known boundaries when the host has not refreshed yet. A past
    // timestamp from an older window must not enqueue another conversation.
    const due = new Set(WINDOWS.filter(window => updated.resets[window] && updated.resets[window] <= at))
    for (const bucket of geminiBuckets(summary)) {
      const window = bucket.window
      if (bucket.disabled === true) {
        due.delete(window)
        delete updated.resets[window]
        continue
      }
      const reset = Date.parse(bucket.resetTime)
      if (!Number.isFinite(reset) || reset <= (updated.handledResets[window] ?? 0)) continue
      if (reset <= at) {
        if (reset >= updated.enabledAt && at - reset < MINUTE) {
          updated.resets[window] = reset
          due.add(window)
        }
      } else if (!due.has(window)) {
        updated.resets[window] = reset
      }
    }
    if (!due.size) return
    for (const window of due) {
      updated.handledResets[window] = updated.resets[window]
      delete updated.resets[window]
    }
    enqueue(updated, at)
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
    persist({ ...state, queue, last: { status: retry ? 'retrying' : status, at, attempt: job.retries + 1 } })
  }

  async function tick() {
    if (ticking || !state.settings.enabled) return
    ticking = true
    try {
      const at = now()
      const observedSettings = state.settings
      let freshQuota
      if (observedSettings.mode === 'reset' && at >= nextQuotaRead) {
        freshQuota = await getQuota()
        nextQuotaRead = now() + 30_000
        if (observedSettings !== state.settings) return
      }
      const updated = { ...state, daily: { ...state.daily }, resets: { ...state.resets },
        handledResets: { ...state.handledResets }, queue: [...state.queue] }
      if (observedSettings.mode === 'daily') discoverDaily(updated, now())
      else discoverResets(updated, now(), freshQuota)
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
        const quota = freshQuota === undefined ? await getQuota() : freshQuota
        if (state.queue[0] !== job) return
        if (isGeminiQuotaEmpty(quota, now())) {
          finish(job, 'quota')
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
