import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { createScheduledChat, startScheduledConversation } from '../sidecars/usage_hud/scheduled-chat.mjs'

const options = {
  enabled: true, mode: 'daily', times: ['13:00', '13:01'], timeZone: 'Asia/Shanghai',
  prompt: 'Only reply OK', maxRetries: 1, retryDelaySeconds: 120,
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
    assert.equal(model, '--model=flash')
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
  assert.throws(() => scheduler.save({ ...options, times: ['24:00'] }), /times/)
  assert.throws(() => scheduler.save({ ...options, timeZone: 'invalid/zone' }), /timeZone/)
  scheduler.save({ ...options, times: [...options.times, options.times[0]] })
  assert.deepEqual(scheduler.snapshot().settings.times, options.times)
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
  scheduler.save({ ...options, mode: 'reset', prompt: '', retryDelaySeconds: 10 })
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
