/**
 * Hook Collector for AGY UsageHUD (V7)
 * Runs synchronously via Antigravity lifecycle hooks, sanitizes telemetry,
 * notifies the sidecar server, and ensures zero interference with user approvals.
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { classifyTool, describeCall, describeCallParts } from '../sidecars/usage_hud/activity-engine.mjs'

const MAX_STDIN_BYTES = 1024 * 1024 // 1MB limit for hook payload
const EVENT_NAME = process.argv[2] || 'unknown'

function getHomeDir() {
  return process.env.USERPROFILE || process.env.HOME || os.homedir()
}

function getSidecarInfo() {
  const home = getHomeDir()
  const candidatePaths = [
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage-hud', 'usage_hud', 'data', 'server_info.json'),
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage-hud', 'data', 'server_info.json'),
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage_hud', 'usage_hud', 'data', 'server_info.json'),
    path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage_hud', 'data', 'server_info.json'),
  ]

  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      try {
        const raw = fs.readFileSync(p, 'utf8')
        const data = JSON.parse(raw)
        if (data && typeof data.port === 'number' && data.port > 0) {
          return data
        }
      } catch {}
    }
  }
  return null
}

async function readStdin() {
  if (process.stdin.isTTY) return ''
  const chunks = []
  let totalBytes = 0

  for await (const chunk of process.stdin) {
    totalBytes += chunk.length
    if (totalBytes > MAX_STDIN_BYTES) {
      break
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

function postToSidecar(port, tokens, eventPayload) {
  return new Promise(resolve => {
    try {
      const data = JSON.stringify(eventPayload)
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/event',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data),
            ...(tokens?.host ? { 'X-Sidecar-Token': tokens.host } : {}),
            ...(tokens?.hud ? { 'X-HUD-Token': tokens.hud } : {}),
          },
        },
        res => {
          res.resume()
          res.on('end', () => resolve(true))
        },
      )

      req.on('error', () => resolve(false))
      req.setTimeout(250, () => {
        req.destroy()
        resolve(false)
      })

      req.write(data)
      req.end()
    } catch {
      resolve(false)
    }
  })
}

function saveAtomicState(artifactDir, sanitizedEvent) {
  if (!artifactDir || !fs.existsSync(artifactDir)) return
  try {
    const sysDir = path.join(artifactDir, '.system_generated')
    fs.mkdirSync(sysDir, { recursive: true })
    const stateFile = path.join(sysDir, 'activity-state.json')
    const tmpFile = path.join(sysDir, `activity-state-${process.pid}-${Date.now()}.tmp`)

    const payload = JSON.stringify(sanitizedEvent, null, 2)
    fs.writeFileSync(tmpFile, payload, 'utf8')
    fs.renameSync(tmpFile, stateFile)
  } catch {}
}

async function main() {
  const eventName = EVENT_NAME
  const rawStdin = await readStdin()

  let raw = {}
  if (rawStdin) {
    try {
      raw = JSON.parse(rawStdin)
    } catch {}
  }

  const conversationId = raw.conversationId || null
  const artifactDir = raw.artifactDirectoryPath || null

  // Build sanitized telemetry payload (NO sensitive secrets, full file bodies or prompt text)
  const sanitized = {
    event: eventName,
    conversationId,
    stepIdx: Number.isInteger(raw.stepIdx) ? raw.stepIdx : 0,
    timestamp: new Date().toISOString(),
  }

  if (raw.toolCall && typeof raw.toolCall === 'object') {
    const parts = describeCallParts(raw.toolCall)
    sanitized.toolCall = {
      name: typeof raw.toolCall.name === 'string' ? raw.toolCall.name.slice(0, 128) : '',
      kind: classifyTool(raw.toolCall.name),
      detail: describeCall(raw.toolCall),
      ...(parts ? { detailKey: parts.key, detailArg: parts.arg } : {}),
    }
  }

  if (raw.error && typeof raw.error === 'string') {
    sanitized.error = raw.error.slice(0, 200)
  }

  if (eventName === 'Stop') {
    sanitized.terminationReason = typeof raw.terminationReason === 'string' ? raw.terminationReason : ''
    sanitized.fullyIdle = raw.fullyIdle !== false
  }

  // 1. Notify sidecar via loopback HTTP if available
  const sidecarInfo = getSidecarInfo()
  if (sidecarInfo && sidecarInfo.port) {
    await postToSidecar(sidecarInfo.port, { host: sidecarInfo.token, hud: sidecarInfo.hudToken }, sanitized)
  }

  // 2. Persist state atomically in the conversation directory
  if (artifactDir) {
    saveAtomicState(artifactDir, sanitized)
  }

  // O painel é a única interface de métricas. O cartão usage-hud.md que este
  // coletor gerava usava outra conta de contexto (200k, somando output) e
  // aparecia no chat com números diferentes do painel; foi desativado.

  // 4. stdout contract: PreToolUse and Stop require a "decision". An empty
  // object fails the host schema and blocks every tool call, so the collector
  // declares "allow" (delegates to the next hook or the default policy) and
  // lets the stop proceed. It never auto-approves or forces execution.
  respond()
}

function respond() {
  if (EVENT_NAME === 'PreToolUse') process.stdout.write('{"decision":"allow"}\n')
  else if (EVENT_NAME === 'Stop') process.stdout.write('{"decision":"stop"}\n')
  else process.stdout.write('{}\n')
}

main().catch(respond)
