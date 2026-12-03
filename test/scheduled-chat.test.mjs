import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { createScheduledChat, startScheduledConversation } from '../sidecars/usage_hud/scheduled-chat.mjs'

const daily = (times, extra = {}) => ({ id: 'daily-1', type: 'daily', enabled: true, times, windows: [], ...extra })
const reset = (extra = {}) => ({ id: 'reset-1', type: 'reset', enabled: true, times: [], windows: ['5h', 'weekly'], ...extra })

const options = {
  enabled: true, timeZone: 'Asia/Shanghai',
  prompt: 'Only reply OK', maxRetries: 1, retryDelaySeconds: 120,
  onlyWhenIdle: true, idleMinutes: 5, weeklyMinPercent: 0,
  triggers: [daily(['13:00', '13:01'])],
}

const id = 'f7370721-c4a2-4c4e-a5a4-1f60c60bdf10'
const quota = (...buckets) => ({ groups: [{ displayName: 'Gemini Models', buckets }] })
const tempDir = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-hud-scheduled-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('agentapi launch passes an opaque prompt argument and parses the native result envelope', async t => {
  const dir = tempDir(t)
  const prompt = '--测试 "quoted" & echo\nprivate prompt'
  fs.writeFileSync(path.join(dir, 'agentapi'), `
    const assert = require('node:assert/strict')
    const [command, model, title, separator, prompt] = process.argv.slice(2)
    assert.equal(command, 'new-conversation')
    assert.equal(model, '--model=gemini-4-hydrogen-low')
    assert.equal(separator, '--')
    assert.equal(prompt, ${JSON.stringify(prompt)})
    console.log(JSON.stringify({ response: { newConversation: { conversationId: '${id}' } } }))
  `)
  const previous = process.env.ANTIGRAVITY_AGENTAPI_EXE
  const cwd = process.cwd()
  try {
    process.chdir(dir)
    process.env.ANTIGRAVITY_AGENTAPI_EXE = process.execPath
    assert.deepEqual(await startScheduledConversation(prompt), { status: 'submitted', id })
  } finally {
    process.chdir(cwd)
    if (previous === undefined) delete process.env.ANTIGRAVITY_AGENTAPI_EXE
    else process.env.ANTIGRAVITY_AGENTAPI_EXE = previous
  }
})

test('daily slots use the configured time zone and retries survive restart independently of later slots', async t => {
  let at = Date.parse('2026-12-01T04:59:59Z')
  let exhausted = true
  let launches = 0
  const dependencies = {
    file: path.join(tempDir(t), 'schedule.json'), now: () => at,
    getQuota: async () => exhausted ? quota({ window: '5h', remainingFraction: 0 }) : null,
    startConversation: async prompt => {
      assert.equal(prompt, options.prompt)
      launches++
      return { status: 'submitted', id }
    },
    readOutcome: () => 'sent',
  }
  let scheduler = createScheduledChat(dependencies)
  assert.throws(() => scheduler.save({ ...options, triggers: [daily(['24:00'])] }), /times/)
  assert.throws(() => scheduler.save({ ...options, timeZone: 'invalid/zone' }), /timeZone/)
  scheduler.save({ ...options, triggers: [daily([...options.triggers[0].times, '13:00'])] })
  assert.deepEqual(scheduler.snapshot().settings.triggers[0].times, ['13:00', '13:01'])
  await scheduler.tick()
  assert.equal(launches, 0)
  at += 1_000
  await scheduler.tick()
  assert.equal(scheduler.snapshot().last.status, 'retrying')
  assert.equal(scheduler.snapshot().pending, at + 120_000)
  scheduler = createScheduledChat(dependencies)
  exhausted = false
  at += 60_000
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(launches, 1)
  assert.equal(scheduler.snapshot().last.status, 'sent')
  await scheduler.tick()
  assert.equal(launches, 1)
  at += 60_000
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(launches, 2)
  assert.equal(scheduler.snapshot().pending, null)
})

test('daily and reset triggers coexist and each card keeps its own next run and last result', async t => {
  let at = Date.parse('2026-12-01T00:59:20Z') // 08:59:20 em Asia/Shanghai
  const resetAt = Date.parse('2026-12-01T01:01:40Z')
  const launches = []
  const scheduler = createScheduledChat({
    file: path.join(tempDir(t), 'schedule.json'), now: () => at,
    getQuota: async () => quota({ window: '5h', remainingFraction: 0.5, resetTime: new Date(resetAt).toISOString() }),
    startConversation: async prompt => {
      launches.push({ at, prompt })
      return { status: 'submitted', id }
    },
    readOutcome: () => 'sent',
  })
  // Os horários ficam depois do reset: a janela de 5h em uso (reset a 1m40s)
  // faria o gatilho de horário ser ignorado, como manda a regra de janela.
  scheduler.save({
    ...options,
    triggers: [daily(['09:02'], { id: 'daily-1' }), daily(['09:04'], { id: 'daily-2' }), reset()],
  })
  await scheduler.tick()
  const first = scheduler.snapshot()
  assert.deepEqual(Object.keys(first.next).sort(), ['daily-1', 'daily-2', 'reset-1'])
  assert.equal(first.next['daily-1'], Date.parse('2026-12-01T01:02:00Z'))
  assert.equal(first.next['daily-2'], Date.parse('2026-12-01T01:04:00Z'))
  assert.equal(first.next['reset-1'], resetAt)

  at = resetAt
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(scheduler.snapshot().lastBy['reset-1'].status, 'sent')

  at = Date.parse('2026-12-01T01:02:00Z')
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(scheduler.snapshot().lastBy['daily-1'].status, 'sent')

  at = Date.parse('2026-12-01T01:04:00Z')
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(scheduler.snapshot().lastBy['daily-2'].status, 'sent')
  assert.equal(launches.length, 3)
  assert.equal(scheduler.snapshot().next['daily-1'], Date.parse('2026-12-02T01:02:00Z'))
})

test('legacy settings migrate to trigger cards and invalid trigger lists are rejected', async t => {
  const file = path.join(tempDir(t), 'schedule.json')
  fs.writeFileSync(file, JSON.stringify({
    settings: { enabled: true, mode: 'reset', times: [], timeZone: 'Asia/Shanghai', prompt: '', maxRetries: 3, retryDelaySeconds: 300 },
    queue: [],
  }))
  const scheduler = createScheduledChat({ file, now: () => Date.parse('2026-12-01T00:00:00Z'), getQuota: async () => null })
  assert.deepEqual(scheduler.snapshot().settings.triggers, [reset()])
  // Configuração antiga ganha os padrões de ociosidade.
  assert.equal(scheduler.snapshot().settings.onlyWhenIdle, true)
  assert.equal(scheduler.snapshot().settings.idleMinutes, 5)
  assert.equal(scheduler.snapshot().settings.weeklyMinPercent, 0)
  assert.throws(() => scheduler.save({ ...options, triggers: [reset(), reset({ id: 'reset-2' })] }), /triggers/)
  assert.throws(() => scheduler.save({ ...options, triggers: [daily([])] }), /times/)
  assert.throws(() => scheduler.save({ ...options, idleMinutes: 0 }), /idle/)
})

test('a delivered scheduled chat deletes its temporary conversation', async t => {
  let at = Date.parse('2026-12-01T05:00:00Z') // 13:00 em Asia/Shanghai
  const deleted = []
  const scheduler = createScheduledChat({
    file: path.join(tempDir(t), 'schedule.json'), now: () => at,
    getQuota: async () => null,
    startConversation: async () => ({ status: 'submitted', id }),
    readOutcome: () => 'sent',
    deleteConversation: async conversationId => {
      deleted.push(conversationId)
      return true
    },
  })
  scheduler.save({ ...options, triggers: [daily(['13:00'])] })
  await scheduler.tick()
  assert.deepEqual(deleted, [])
  await scheduler.tick()
  assert.deepEqual(deleted, [id])
})

test('a busy user skips the run and an idle user still triggers it', async t => {
  let at = Date.parse('2026-12-01T05:00:00Z') // 13:00 em Asia/Shanghai
  let launches = 0
  let idle = false
  const dependencies = {
    file: path.join(tempDir(t), 'schedule.json'), now: () => at,
    getQuota: async () => null,
    startConversation: async () => {
      launches++
      return { status: 'submitted', id }
    },
    readOutcome: () => 'sent',
    isUserIdle: () => idle,
  }
  let scheduler = createScheduledChat(dependencies)
  scheduler.save({ ...options, triggers: [daily(['13:00'])] })
  await scheduler.tick()
  assert.equal(launches, 0)
  assert.equal(scheduler.snapshot().last.status, 'active')
  assert.equal(scheduler.snapshot().pending, null)

  // Desligar a espera por ociosidade volta a disparar mesmo com o usuário ativo.
  at += 60_000
  scheduler.save({ ...options, onlyWhenIdle: false, triggers: [daily(['13:01'])] })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(launches, 1)
  assert.equal(scheduler.snapshot().last.status, 'sent')
})

test('the weekly floor skips the run and a plan without the 5h window still works', async t => {
  let at = Date.parse('2026-12-01T05:00:00Z') // 13:00 em Asia/Shanghai
  let launches = 0
  let weekly = 0.2
  const scheduler = createScheduledChat({
    file: path.join(tempDir(t), 'schedule.json'), now: () => at,
    // Plano sem janela de 5h: só a cota semanal é exposta.
    getQuota: async () => quota({
      window: 'weekly', remainingFraction: weekly, resetTime: new Date(at + 3 * 86_400_000).toISOString(),
    }),
    startConversation: async () => {
      launches++
      return { status: 'submitted', id }
    },
    readOutcome: () => 'sent',
  })
  scheduler.save({ ...options, weeklyMinPercent: 30, triggers: [daily(['13:00'])] })
  await scheduler.tick()
  assert.equal(launches, 0)
  assert.equal(scheduler.snapshot().last.status, 'weekly')

  // Semana acima do piso: dispara, e a ausência do bucket de 5h não quebra nada.
  at += 60_000
  weekly = 0.8
  scheduler.save({ ...options, weeklyMinPercent: 30, triggers: [daily(['13:01'])] })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(launches, 1)
  assert.equal(scheduler.snapshot().last.status, 'sent')
})

test('a scheduled time only fires while the 5h window is untouched', async t => {
  let at = Date.parse('2026-12-01T05:00:00Z') // 13:00 em Asia/Shanghai
  let launches = 0
  let resetAt = at + 3 * 3600_000
  const scheduler = createScheduledChat({
    file: path.join(tempDir(t), 'schedule.json'), now: () => at,
    getQuota: async () => quota({
      window: '5h', remainingFraction: 0.6, resetTime: new Date(resetAt).toISOString(),
    }),
    startConversation: async () => {
      launches++
      return { status: 'submitted', id }
    },
    readOutcome: () => 'sent',
  })
  scheduler.save({ ...options, triggers: [daily(['13:00'])] })
  await scheduler.tick()
  assert.equal(launches, 0)
  assert.equal(scheduler.snapshot().last.status, 'window')
  assert.equal(scheduler.snapshot().pending, null)

  // Janela zerada (reset a 5h de distância): o gatilho volta a disparar.
  at += 60_000
  resetAt = at + 5 * 3600_000
  scheduler.save({ ...options, triggers: [daily(['13:01'])] })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(launches, 1)
  assert.equal(scheduler.snapshot().last.status, 'sent')
})

test('simultaneous quota boundaries start one chat and a quota rejection in that chat is retried only once', async t => {
  let at = Date.parse('2026-12-01T04:59:50Z')
  const resetTime = new Date(at + 10_000).toISOString()
  let launches = 0
  const scheduler = createScheduledChat({
    file: path.join(tempDir(t), 'schedule.json'), now: () => at,
    getQuota: async () => quota(
      { window: '5h', remainingFraction: 0, resetTime },
      { window: 'weekly', remainingFraction: 0, resetTime },
    ),
    startConversation: async prompt => {
      assert.match(prompt, /^Reply with only (OK|Hello|Ready)\./)
      launches++
      return { status: 'submitted', id }
    },
    readOutcome: () => 'quota',
  })
  scheduler.save({ ...options, triggers: [reset()], prompt: '', retryDelaySeconds: 10 })
  await scheduler.tick()
  at += 10_000
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(launches, 1)
  assert.equal(scheduler.snapshot().last.status, 'retrying')
  at += 10_000
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(launches, 2)
  assert.equal(scheduler.snapshot().last.status, 'quota')
  at += 30_000
  await scheduler.tick()
  assert.equal(launches, 2)
  assert.equal(scheduler.snapshot().pending, null)
})

test('an interrupted launch is recorded as unconfirmed on restart without sending the prompt again', async t => {
  const file = path.join(tempDir(t), 'schedule.json')
  let launches = 0
  const dependencies = {
    file, now: () => Date.parse('2026-12-01T05:00:00Z'), getQuota: async () => null,
    startConversation: async () => {
      launches++
      throw new Error('interrupted launch')
    },
  }
  const first = createScheduledChat(dependencies)
  first.save(options)
  await assert.rejects(first.tick(), /interrupted launch/)
  const restarted = createScheduledChat(dependencies)
  await restarted.tick()
  await restarted.tick()
  assert.equal(launches, 1)
  assert.equal(restarted.snapshot().last.status, 'unconfirmed')
})

test('settings HTTP endpoint requires a token from the local HUD and persists valid changes', async t => {
  const dir = tempDir(t)
  const child = spawn(process.execPath, ['sidecars/usage_hud/server.mjs'], {
    env: { ...process.env, ANTIGRAVITY_EXECUTABLE_DATA_DIR: dir, ANTIGRAVITY_SIDECAR_WEB_PORT: '0', USAGE_HUD_NO_INFO: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const [firstOutput] = await once(child.stdout, 'data')
    const base = String(firstOutput).match(/http:\/\/127\.0\.0\.1:\d+/)[0]
    const endpoint = base + '/api/scheduled-chat'
    const page = await fetch(base + '/ui.html')
    assert.equal(page.headers.get('access-control-allow-origin'), null)
    const token = (await page.text()).match(/name="hud-schedule-token" content="([a-f0-9]{64})"/)[1]
    assert.equal((await fetch(endpoint)).status, 403)
    const headers = { 'Content-Type': 'application/json', 'X-HUD-Schedule-Token': token }
    assert.equal((await (await fetch(endpoint, { headers })).json()).settings.enabled, false)
    const post = body => fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body) })
    assert.equal((await post({ ...options, maxRetries: -1 })).status, 400)
    const settings = { ...options, enabled: false }
    assert.deepEqual((await (await post(settings)).json()).settings, settings)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'scheduled-chat.json'), 'utf8')).settings, settings)
  } finally {
    child.kill()
    await once(child, 'exit')
  }
})
