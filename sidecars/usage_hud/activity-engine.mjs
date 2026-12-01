/**
 * Activity Engine for AGY UsageHUD (V7)
 * Maps real Antigravity tool and lifecycle events to mascot activities and sanitized details.
 */

import { getActivityTexts, getMessages, normalizeLocale } from './i18n.mjs'

export const TOOL_KINDS = {
  // Web search
  search_web: 'web',
  // Page reading
  read_url_content: 'page',
  // Built-in browser
  webview_browser: 'browser',
  // File viewing / reading
  view_file: 'reading',
  read_file: 'reading',
  // Project searching / listing
  list_dir: 'files',
  find_by_name: 'files',
  grep_search: 'files',
  list_resources: 'files',
  // File editing / writing
  write_to_file: 'writing',
  replace_file_content: 'writing',
  multi_replace_file_content: 'writing',
  write_file: 'writing',
  edit_file: 'writing',
  // Terminal and task execution
  run_command: 'terminal',
  manage_task: 'terminal',
  // Subagents
  invoke_subagent: 'agents',
  manage_subagents: 'agents',
  define_subagent: 'agents',
  send_message: 'agents',
  swarm: 'agents',
  run_workflow: 'agents',
  // User interaction
  ask_question: 'question',
  ask_permission: 'question',
  // Generation
  generate_image: 'image',
  // Timer / background work
  schedule: 'timer',
  // Generic tools (list_permissions, list_plugin_accounts, search_marketplace,
  // call_mcp_tool, mcp_*) fall into 'external' (see classifyTool).
}

const ACTIVITY_META = {
  idle: { glyph: '' },
  web: {
    tool: 'search_web',
    glyph: '<g class="globe"><circle cx="99" cy="88" r="12"/><g class="globe-grid"><ellipse cx="99" cy="88" rx="5" ry="12"/><path d="M87 88h24m-22-6h20m-20 12h20"/></g></g>',
  },
  page: {
    tool: 'read_url_content',
    glyph: '<path d="M87 76h20v25H87Zm0 6h20m-15 6h10m-10 6h7"/>',
  },
  reading: {
    tool: 'view_file',
    glyph: '',
  },
  files: {
    tool: 'grep_search',
    glyph: '<path d="M85 80h11l4 4h12v17H85Z"/><circle cx="96" cy="91" r="4"/><path d="m99 94 5 5"/>',
  },
  writing: {
    tool: 'edit_file',
    glyph: '<path d="m87 96 16-17 6 6-16 17-8 2Zm12-13 6 6"/>',
  },
  terminal: {
    tool: 'run_command',
    glyph: '<path d="M84 78h29v24H84Zm0 5h29m-23 6 4 4-4 4"/><path class="cursor" d="M99 97h7"/>',
  },
  agents: {
    tool: 'invoke_subagent',
    glyph: '',
  },
  question: {
    tool: 'ask_question',
    glyph: '<path d="M85 77h27v20h-11l-8 7v-7h-8Zm10 7q0-5 5-5t5 5q0 3-5 5v2m0 3v1"/>',
  },
  image: {
    tool: 'generate_image',
    glyph: '<path d="M85 78h28v24H85Zm2 22 8-9 6 5 5-8 6 12"/><circle cx="94" cy="85" r="2"/>',
  },
  external: {
    glyph: '<circle cx="92" cy="86" r="5"/><circle cx="106" cy="97" r="5"/><path d="m96 90 6 4"/>',
  },
  model: {
    glyph: '<g class="thought-bubble"><path d="M85 13h23q7 0 7 7v9q0 7-7 7H85q-7 0-7-7v-9q0-7 7-7Z"/><circle cx="79" cy="41" r="3"/><circle cx="74" cy="47" r="1.8"/></g><g fill="currentColor" stroke="none"><circle class="thought-dot" cx="88" cy="25" r="1.5"/><circle class="thought-dot" cx="97" cy="25" r="1.5"/><circle class="thought-dot" cx="106" cy="25" r="1.5"/></g>',
  },
  browser: {
    tool: 'webview_browser',
    glyph: '',
  },
  timer: {
    tool: 'schedule',
    glyph: '',
  },
  done: { glyph: '' },
  interrupted: { glyph: '' },
  waiting: { glyph: '' },
  ended: { glyph: '<path d="M94 80v18m9-18v18"/>' },
  error: { glyph: '<circle cx="100" cy="89" r="12"/><path d="M100 82v8m0 5v1"/>' },
}

export function getActivities(locale = 'pt-BR') {
  const texts = getActivityTexts(locale)
  const out = {}
  for (const [key, meta] of Object.entries(ACTIVITY_META)) {
    out[key] = { ...texts[key], ...meta }
  }
  return out
}

export const ACTIVITIES = getActivities('pt-BR')

export function classifyTool(name) {
  if (typeof name !== 'string') return 'external'
  if (Object.hasOwn(TOOL_KINDS, name)) return TOOL_KINDS[name]
  if (name.startsWith('swarm_')) return 'agents'
  return 'external'
}

// Transient pose duration (done, interrupted, error, ended) before settling.
export const SETTLE_MS = 6000
// Tool error: brief alert before returning to flow.
export const TOOL_ERROR_MS = 4000

const CANCEL_REASONS = new Set(['USER_CANCELED', 'USER_CANCELLED', 'CANCELED', 'CANCELLED'])

// Hook delivers EXECUTOR_TERMINATION_REASON_* without prefix; accept both.
export function normalizeReason(raw) {
  if (typeof raw !== 'string') return ''
  return raw.trim().toUpperCase().replace(/^EXECUTOR_TERMINATION_REASON_/, '')
}

// Stop -> reaction: NO_TOOL_CALL is normal end; cancel wins over error; rest
// (limits, terminal step, hook, empty reason) is "ended", not "done".
export function stopReaction(reason, error) {
  const r = normalizeReason(reason)
  if (CANCEL_REASONS.has(r)) return 'interrupted'
  if (r === 'ERROR' || (typeof error === 'string' && error.trim())) return 'error'
  if (r === 'NO_TOOL_CALL') return 'done'
  return 'ended'
}

export function sanitizeText(val, maxLen = 80) {
  if (typeof val !== 'string') return ''
  return val
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

export function sanitizeBasename(filePath, maxLen = 60) {
  if (typeof filePath !== 'string') return ''
  const clean = filePath.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim()
  const parts = clean.split(/[/\\]/).filter(Boolean)
  const base = parts.pop() || clean
  return sanitizeText(base, maxLen)
}

export function describeCallParts(call) {
  if (!call || typeof call !== 'object') return { key: 'activityRunning', arg: '' }
  if (typeof call.detailKey === 'string' && call.detailKey) {
    return {
      key: call.detailKey,
      arg: typeof call.detailArg === 'string' ? sanitizeText(call.detailArg, 80) : '',
    }
  }

  const name = typeof call.name === 'string' ? call.name : ''
  const args = call.args && typeof call.args === 'object' ? call.args : {}

  if (name === 'search_web') {
    const q = sanitizeText(args.query || args.Query || '')
    if (q) return { key: 'callSearch', arg: q }
  }
  if (name === 'read_url_content') {
    const uStr = args.Url || args.url || ''
    try {
      const u = new URL(uStr)
      if (['http:', 'https:'].includes(u.protocol)) return { key: 'callSource', arg: u.hostname }
    } catch {}
    const cleanUrl = sanitizeText(uStr, 40)
    if (cleanUrl) return { key: 'callSource', arg: cleanUrl }
  }
  if (name === 'view_file' || name === 'read_file') {
    const p = sanitizeBasename(args.AbsolutePath || args.Path || args.path || '')
    if (p) return { key: 'callFile', arg: p }
  }
  if (['write_to_file', 'replace_file_content', 'multi_replace_file_content', 'write_file', 'edit_file'].includes(name)) {
    const p = sanitizeBasename(args.TargetFile || args.Path || args.path || '')
    if (p) return { key: 'callFile', arg: p }
  }
  if (name === 'grep_search') {
    const q = sanitizeText(args.Query || args.query || '')
    if (q) return { key: 'callProjectSearch', arg: q }
  }
  if (name === 'list_dir' || name === 'find_by_name') {
    const d = sanitizeBasename(args.DirectoryPath || args.Path || args.SearchPath || '')
    if (d) return { key: 'callFolder', arg: d }
  }
  if (name === 'run_command') {
    const summary = sanitizeText(args.toolSummary || '')
    if (summary) return { key: 'callCommand', arg: summary }
    const cmd = sanitizeText(args.CommandLine || args.command || '', 50)
    if (cmd) return { key: 'callCommand', arg: cmd }
  }
  if (name === 'manage_task') {
    const action = sanitizeText(args.Action || args.action || '')
    if (action) return { key: 'callBackgroundTask', arg: action }
  }
  if (name === 'invoke_subagent') {
    const role = sanitizeText(args.Role || args.TypeName || '')
    if (role) return { key: 'callInvokeSubagent', arg: role }
  }
  if (name === 'ask_question' || name === 'ask_permission') {
    return { key: 'callAskUser', arg: '' }
  }
  if (name === 'webview_browser') {
    const uStr = args.Url || args.url || ''
    try {
      const u = new URL(uStr)
      if (['http:', 'https:'].includes(u.protocol)) return { key: 'callBrowser', arg: u.hostname }
    } catch {}
    const action = sanitizeText(args.Action || args.action || args.toolSummary || '', 50)
    if (action) return { key: 'callBrowser', arg: action }
  }
  if (name === 'send_message') return { key: 'callSendMessage', arg: '' }
  if (name === 'define_subagent') return { key: 'callDefineSubagent', arg: '' }
  if (name === 'manage_subagents') {
    const action = sanitizeText(args.Action || args.action || '')
    if (action) return { key: 'callManageSubagents', arg: action }
  }
  if (name === 'call_mcp_tool') {
    const server = sanitizeText(args.ServerName || args.serverName || args.server || '', 30)
    const tool = sanitizeText(args.ToolName || args.toolName || args.tool || '', 40)
    if (server || tool) return { key: 'callMcpNamed', arg: [server, tool].filter(Boolean).join(' · ') }
    return { key: 'callMcpRunning', arg: '' }
  }
  if (name.startsWith('mcp_')) {
    const tool = sanitizeText(name.slice(4), 50)
    if (tool) return { key: 'callMcpNamed', arg: tool }
  }

  return null
}

export function formatCallParts(parts, kind, locale = 'pt-BR') {
  const msg = getMessages(locale)
  const acts = getActivityTexts(locale)
  if (!parts) return acts[kind]?.detail || msg.runningTool
  const entry = msg[parts.key]
  if (typeof entry === 'function') return entry(parts.arg)
  if (typeof entry === 'string') return entry
  return acts[kind]?.detail || msg.runningTool
}

export function describeCall(call, locale = 'pt-BR') {
  if (!call || typeof call !== 'object') return getMessages(locale).activityRunning
  const name = typeof call.name === 'string' ? call.name : ''
  const kind = classifyTool(name)
  const parts = describeCallParts(call)
  if (parts) return formatCallParts(parts, kind, locale)

  // Legacy sanitized collector payload (without args or detailKey): preserve detail.
  if (typeof call.detail === 'string' && call.detail.trim()) return sanitizeText(call.detail, 100)

  return formatCallParts(null, kind, locale)
}

export function createActivityModel(conversationId, options = {}) {
  if (typeof conversationId !== 'string' || !conversationId) {
    throw new TypeError('conversationId is required')
  }
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const settleMs = Number.isFinite(options.settleMs) ? options.settleMs : SETTLE_MS
  const toolErrorMs = Number.isFinite(options.toolErrorMs) ? options.toolErrorMs : TOOL_ERROR_MS
  const defaultLoc = normalizeLocale(options.locale, 'pt-BR')

  const activeCalls = new Map()      // key: `${stepIdx}:${name}` -> { kind, parts, rawDetail, startedAt }
  const completedKeys = new Set()
  let kind = 'idle'                  // settled state
  let transient = null               // { kind, detailSpec, until }
  let lastEvent = 'none'
  let lastKey = ''
  let stopped = false
  let lastReturnedKind = ''
  let lastReturnedName = ''
  let customDetailSpec = null
  let terminationReason = ''
  let fullyIdle = true

  function eventTime(payload) {
    const t = now()
    const at = typeof payload.timestamp === 'string' ? Date.parse(payload.timestamp) : NaN
    return Number.isFinite(at) && at <= t + 1000 ? Math.min(at, t) : t
  }

  function setTransient(tKind, ms, detailSpec, at) {
    const until = at + ms
    transient = until > now() ? { kind: tKind, detailSpec, until } : null
  }

  function liveTransient() {
    if (transient && now() >= transient.until) transient = null
    return transient
  }

  function formatDetailSpec(spec, locale) {
    const msg = getMessages(locale)
    const acts = getActivityTexts(locale)
    if (!spec) return ''
    if (spec.type === 'thinking') return msg.modelThinking
    if (spec.type === 'subagents') return msg.subagentsActive(spec.runningCount, spec.totalCount)
    if (spec.type === 'toolError') {
      const label = acts[spec.toolKind]?.label || spec.toolName
      return msg.returnedError(label)
    }
    if (spec.type === 'stop') {
      const bg = spec.fullyIdle ? '' : msg.backgroundSuffix
      if (spec.reaction === 'done') return spec.fullyIdle ? acts.done.detail : msg.stopDoneBg(bg)
      if (spec.reaction === 'interrupted') return msg.stopInterrupted(bg)
      if (spec.reaction === 'error') return msg.stopError(bg)
      const reasonText = msg.reasonLabels[spec.reason] || spec.reason || msg.reasonUnknown
      return msg.stopEnded(reasonText, bg)
    }
    return ''
  }

  function settledDetail(locale) {
    const msg = getMessages(locale)
    const acts = getActivityTexts(locale)
    if (customDetailSpec) return formatDetailSpec(customDetailSpec, locale)
    if (kind === 'waiting' && stopped && !fullyIdle) return msg.backgroundPending
    if (kind === 'waiting' && (lastReturnedKind || lastReturnedName)) {
      const label = acts[lastReturnedKind]?.label || lastReturnedName
      return msg.returnedWaiting(label)
    }
    return acts[kind]?.detail || acts.idle.label
  }

  function snapshot(locale = defaultLoc) {
    const loc = normalizeLocale(locale, defaultLoc)
    const acts = getActivityTexts(loc)
    const running = [...activeCalls.values()]
    const t = running.length > 0 ? null : liveTransient()
    const effectiveKind = running.length > 0 ? running[running.length - 1].kind : t ? t.kind : kind

    let detail = ''
    if (running.length > 0) {
      const current = running[running.length - 1]
      if (current.parts) {
        detail = formatCallParts(current.parts, effectiveKind, loc)
      } else if (current.rawDetail) {
        detail = current.rawDetail
      } else {
        detail = acts[effectiveKind]?.detail || ''
      }
    } else if (t) {
      detail = formatDetailSpec(t.detailSpec, loc)
    } else {
      detail = settledDetail(loc)
    }

    return {
      conversationId,
      kind: effectiveKind,
      label: acts[effectiveKind]?.label || acts.external.label,
      title: acts[effectiveKind]?.title || acts.external.title,
      detail,
      activeCount: activeCalls.size,
      lastEvent,
      hasError: effectiveKind === 'error',
      stopped,
      fullyIdle,
      terminationReason,
      // ms until transient pose settles; 0 when no transient pose is active.
      settleMs: t ? Math.max(0, t.until - now()) : 0,
      updatedAt: new Date(now()).toISOString(),
    }
  }

  function receive(event, payload, locale = defaultLoc) {
    if (!payload || typeof payload !== 'object') return snapshot(locale)
    if (payload.conversationId && payload.conversationId !== conversationId) return snapshot(locale)

    const validEvents = ['SessionStart', 'PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop']
    if (!validEvents.includes(event)) return snapshot(locale)

    // The same event arrives via POST and later via reading activity-state.json.
    if (typeof payload.timestamp === 'string' && payload.timestamp) {
      const key = `${event}|${payload.timestamp}|${payload.stepIdx ?? ''}|${payload.toolCall?.name ?? ''}`
      if (key === lastKey) return snapshot(locale)
      lastKey = key
    }

    lastEvent = event
    const at = eventTime(payload)

    if (event === 'PreToolUse') {
      stopped = false
      const name = payload.toolCall?.name
      const stepIdx = payload.stepIdx ?? 0
      if (typeof name === 'string' && name.length <= 128) {
        const key = `${stepIdx}:${name}`
        if (!completedKeys.has(key)) {
          const tKind = classifyTool(name)
          const parts = describeCallParts(payload.toolCall)
          const rawDetail = !parts && typeof payload.toolCall?.detail === 'string' && payload.toolCall.detail.trim()
            ? sanitizeText(payload.toolCall.detail, 100)
            : ''
          activeCalls.set(key, { kind: tKind, parts, rawDetail, startedAt: at })
          kind = tKind
          transient = null
          customDetailSpec = null
        }
      }
    } else if (event === 'PostToolUse') {
      const name = payload.toolCall?.name
      const stepIdx = payload.stepIdx ?? 0
      if (typeof name === 'string') {
        const key = `${stepIdx}:${name}`
        activeCalls.delete(key)
        completedKeys.add(key)
        lastReturnedKind = classifyTool(name)
        lastReturnedName = name
        kind = activeCalls.size > 0 ? [...activeCalls.values()].pop().kind : 'waiting'
        customDetailSpec = null
        const isErr = typeof payload.error === 'string' && payload.error.trim().length > 0
        if (isErr) setTransient('error', toolErrorMs, { type: 'toolError', toolKind: lastReturnedKind, toolName: name }, at)
      }
    } else if (event === 'SessionStart') {
      stopped = false
      activeCalls.clear()
      transient = null
      kind = 'idle'
      customDetailSpec = null
      terminationReason = ''
      fullyIdle = true
    } else if (event === 'PreInvocation') {
      stopped = false
      if (activeCalls.size === 0) {
        kind = 'model'
        transient = null
        customDetailSpec = { type: 'thinking' }
      }
    } else if (event === 'PostInvocation') {
      if (activeCalls.size === 0) {
        kind = 'waiting'
        customDetailSpec = null
      }
    } else if (event === 'Stop') {
      activeCalls.clear()
      stopped = true
      terminationReason = normalizeReason(payload.terminationReason)
      fullyIdle = payload.fullyIdle !== false
      kind = fullyIdle ? 'idle' : 'waiting'
      customDetailSpec = null
      const reaction = stopReaction(terminationReason, payload.error)
      setTransient(reaction, settleMs, { type: 'stop', reaction, reason: terminationReason, fullyIdle }, at)
    }

    return snapshot(locale)
  }

  function setSubagentsInfo(runningCount, totalCount) {
    if (runningCount > 0 && activeCalls.size === 0 && kind !== 'model') {
      kind = 'agents'
      customDetailSpec = { type: 'subagents', runningCount, totalCount }
    }
  }

  return { receive, snapshot, setSubagentsInfo }
}
