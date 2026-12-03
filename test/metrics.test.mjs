import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  contextFromSteps,
  contextPct,
  latestConversationId,
  modelFromSteps,
  parseDbTime,
  projectOf,
  compactTimeLeft,
  quotaFor,
  quotaLimits,
  quotaReading,
  quotaSummaryReading,
  resolveContextWindow,
  splitModel,
  splitModelId,
  modelInfo,
  modelLabel,
  taskIndex,
} from '../sidecars/usage_hud/metrics.mjs'

console.log('🧪 Métricas do AGY UsageHUD\n')

// 1. O prompt é input + cache; output não entra na conta.
{
  const steps = [
    { type: 'PLANNER_RESPONSE', input_tokens: 50088, cache_read_tokens: 8765, output_tokens: 572 },
    { type: 'PLANNER_RESPONSE', input_tokens: 2531, cache_read_tokens: 138351, output_tokens: 228 },
  ]
  const reading = contextFromSteps(steps)
  assert.equal(reading.tokens, 140882, 'contexto deve ser input + cache')
  assert.equal(reading.output, 228)
  assert.equal(contextPct(reading.tokens, 1_048_576), 13)
}
console.log('   ✓ Contexto = input + cache, sem somar output.')

// 2. O último model selection manda.
{
  const steps = [
    { type: 'USER_INPUT', content: 'Model Selection` from None to Claude Opus 5.5 (Medium). No need to comment' },
    { type: 'USER_INPUT', content: 'Model Selection` from Claude Opus 5.5 (Medium) to Gemini 4 Hydrogen (Medium). No need' },
  ]
  assert.equal(modelFromSteps(steps), 'Gemini 4 Hydrogen (Medium)')
  assert.deepEqual(splitModel('Gemini 4 Hydrogen (Medium)'), { name: 'Gemini 4 Hydrogen', effort: 'Medium' })
}
console.log('   ✓ Modelo e esforço vêm da última troca registrada.')

// 3. O limite vem do host; sem ele, o percentual fica null.
{
  assert.equal(contextPct(141110, 256000), 55)
  assert.equal(contextPct(141110, null), null)
}
console.log('   ✓ Percentual usa o limite do host; sem limite, não inventa.')

// 4. Cota só do modelo pedido; nada de cair no Flash por acidente.
{
  const models = [
    { label: 'Gemini 4 Hydrogen (Medium)', quotaInfo: { remainingFraction: 0.987, resetTime: '2026-11-14T15:49:34Z' } },
    { label: 'Claude Opus 5.5 (Medium)', quotaInfo: { resetTime: '2026-11-20T11:44:54Z' } },
  ]
  const gemini = quotaFor(models, 'Gemini 4 Hydrogen (Medium)')
  assert.equal(gemini.remainingFraction, 0.987)
  assert.equal(quotaFor(models, 'Claude Opus 5.5 (Medium)').remainingFraction, null)
  assert.equal(quotaFor(models, 'Gemini 9 Inexistente'), null, 'sem correspondência não pode escolher outro modelo')
  assert.equal(quotaFor(models, 'Claude Opus 5.5 (High)'), null)

  // Normalização de parênteses e XHigh <-> Extra High (ex.: Gemini 4 Neon)
  const neonModels = [
    { label: 'Gemini 4 Neon High', quotaInfo: { remainingFraction: 0.72, resetTime: '2026-11-24T15:00:00Z' } },
    { label: 'Gemini 4 Neon Extra High', quotaInfo: { remainingFraction: 0.64, resetTime: '2026-11-24T15:00:00Z' } },
  ]
  assert.equal(quotaFor(neonModels, 'Gemini 4 Neon (High)').remainingFraction, 0.72)
  assert.equal(quotaFor(neonModels, 'Gemini 4 Neon (XHigh)').remainingFraction, 0.64)
}
console.log('   ✓ Cota sem fallback para outro modelo.')

// 5. Sem percentual, mostra renovação e nenhum número.
{
  const now = Date.parse('2026-11-14T12:00:00Z')
  const reading = quotaReading({ label: 'Claude Opus 5.5 (Medium)', remainingFraction: null, resetTime: '2026-11-20T11:44:54Z' }, now)
  assert.equal(reading.exposed, false)
  assert.equal(reading.consumedPct, null)
  assert.ok(reading.timeLeftMs > 0)
  assert.ok(reading.resetLabel)

  const known = quotaReading({ label: 'Gemini 4 Hydrogen', remainingFraction: 0.75, resetTime: '2026-11-14T15:49:34Z' }, now)
  assert.equal(known.exposed, true)
  assert.equal(known.consumedPct, 25)
  assert.equal(known.remainingPct, 75)
}
console.log('   ✓ Cota exposta e cota ausente tratadas de forma diferente.')

// 6. A cota real do View Usage tem 5 horas e semana; o painel usa a janela
//    principal do modelo ativo e deixa o resto no detalhe.
{
  const now = Date.parse('2026-11-16T20:00:00Z')
  const reset = ms => new Date(now + ms).toISOString()
  const summary = {
    groups: [
      {
        displayName: 'Gemini Models',
        description: 'Models within this group: Gemini 4 Hydrogen, Gemini 3.8 Flash',
        buckets: [
          { window: 'weekly', remainingFraction: 0.82, resetTime: reset(4 * 86_400_000 + 14 * 3_600_000) },
          { window: '5h', remainingFraction: 0.92, resetTime: reset(3 * 3_600_000 + 30 * 60_000) },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B',
        buckets: [
          { window: 'weekly', remainingFraction: 0, resetTime: reset(3 * 86_400_000 + 15 * 3_600_000) },
          { window: '5h', remainingFraction: 1, disabled: true, resetTime: reset(4 * 3_600_000 + 59 * 60_000) },
        ],
      },
      {
        displayName: 'Gemini 4 Argon',
        buckets: [
          { window: 'weekly', remainingFraction: 0.81, resetTime: reset(6 * 86_400_000) },
        ],
      },
    ],
  }

  const argon = quotaSummaryReading(summary, 'Orchestrator (Argon)', now)
  assert.equal(argon.window, '5 horas')
  assert.equal(argon.windowKey, '5h')
  assert.equal(argon.remainingPct, 92)
  assert.equal(argon.consumedPct, 8)
  assert.equal(argon.resetLabel, 'em 3h30')
  assert.equal(argon.fiveHour.remainingPct, 92)
  assert.equal(argon.fiveHour.consumedPct, 8)
  assert.equal(argon.weekly.remainingPct, 82)
  assert.equal(argon.weekly.consumedPct, 18)
  assert.deepEqual(argon.detail.map(row => [row.name, row.remainingPct]), [
    ['Semana', 82],
    ['Gemini 4 Argon · própria', 81],
  ])

  const hydrogen = quotaSummaryReading(summary, 'Gemini 4 Hydrogen (Medium)', now)
  assert.deepEqual(hydrogen.detail.map(row => [row.name, row.remainingPct]), [['Semana', 82]])

  const claude = quotaSummaryReading(summary, 'Claude Opus 5.5 (Medium)', now)
  assert.equal(claude.window, 'semana')
  assert.equal(claude.windowKey, 'weekly')
  assert.equal(claude.remainingPct, 0)
  assert.equal(claude.resetLabel, 'em 3d15h')
  assert.equal(claude.fiveHour.disabled, true)
  assert.equal(claude.fiveHour.exposed, false)
  assert.equal(claude.weekly.remainingPct, 0)
  assert.equal(claude.weekly.consumedPct, 100)
  assert.deepEqual(claude.detail, [{ name: '5 horas', notApplicable: true, remainingPct: null, resetLabel: null }])
  assert.match(claude.note, /5 horas não se aplica/i)

  const neon = quotaSummaryReading(summary, 'Gemini 4 Neon (XHigh)', now)
  assert.equal(neon.window, '5 horas')
  assert.equal(neon.remainingPct, 92)

  // Quando o horário de reset de 5h já passou mas o host ainda devolve snapshot antigo,
  // a leitura já restaura 100% restante imediatamente.
  const expiredSummary = {
    groups: [
      {
        displayName: 'Gemini Models',
        description: 'Models within this group: Gemini 4 Hydrogen',
        buckets: [
          { window: 'weekly', remainingFraction: 0.70, resetTime: reset(3 * 86_400_000 + 5 * 3_600_000 + 12 * 60_000) },
          { window: '5h', remainingFraction: 0.24, resetTime: new Date(now - 5_000).toISOString() },
        ],
      },
    ],
  }
  const rolled = quotaSummaryReading(expiredSummary, 'Gemini 4 Hydrogen', now, 'zh-CN')
  assert.equal(rolled.remainingPct, 100)
  assert.equal(rolled.consumedPct, 0)
  assert.equal(rolled.fiveHour.remainingPct, 100)
  assert.equal(rolled.fiveHour.expired, true)
  assert.equal(rolled.weekly.remainingPct, 70)
  assert.equal(rolled.weekly.days, 3)
  assert.equal(rolled.weekly.hours, 5)
  assert.equal(rolled.weekly.minutes, 12)

  assert.equal(quotaSummaryReading(summary, 'Gemini 9 Inexistente', now), null)
  assert.equal(quotaSummaryReading({ groups: [] }, 'Gemini 4 Hydrogen', now), null)
  assert.equal(compactTimeLeft(3 * 3_600_000 + 30 * 60_000), '3h30')
  assert.equal(compactTimeLeft(4 * 86_400_000 + 14 * 3_600_000), '4d14h')
  assert.equal(compactTimeLeft(6 * 86_400_000), '6d')
}
console.log('   ✓ Cota de 5h e semanal separadas pelo grupo do modelo ativo.')

// 7. Utilitários de banco e projeto.
{
  assert.equal(parseDbTime('2026-11-14 10:55:46.2862034+00:00') > 0, true)
  assert.equal(projectOf('["file:///e%3A/Users/aliso/Documents/.Bali_Brain"]'), '.Bali_Brain')
  assert.equal(projectOf('["file:///home/ubuntu/workspace/agy-usage-hud"]'), 'agy-usage-hud')
  assert.equal(projectOf(''), null)
}
console.log('   ✓ Timestamp do SQLite e nome do projeto (Windows e Ubuntu).')

// 8. Suporte a inglês (en) e chinês simplificado (zh-CN) na leitura de cotas.
{
  const now = Date.parse('2026-11-16T20:00:00Z')
  const reset = ms => new Date(now + ms).toISOString()
  const summary = {
    groups: [
      {
        displayName: 'Gemini Models',
        description: 'Models within this group: Gemini 4 Hydrogen',
        buckets: [
          { window: 'weekly', remainingFraction: 0.82, resetTime: reset(4 * 86_400_000 + 14 * 3_600_000) },
          { window: '5h', remainingFraction: 0.92, resetTime: reset(3 * 3_600_000 + 30 * 60_000) },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        description: 'Models within this group: Claude Opus 5.5',
        buckets: [
          { window: 'weekly', remainingFraction: 0, resetTime: reset(3 * 86_400_000 + 15 * 3_600_000) },
          { window: '5h', remainingFraction: 1, disabled: true, resetTime: reset(4 * 3_600_000) },
        ],
      },
    ],
  }

  const enGemini = quotaSummaryReading(summary, 'Gemini 4 Hydrogen', now, 'en')
  assert.equal(enGemini.window, '5 hours')
  assert.equal(enGemini.resetLabel, 'in 3h30')
  assert.equal(enGemini.detail[0].name, 'Weekly')
  assert.match(enGemini.note, /5-hour window/i)

  const zhGemini = quotaSummaryReading(summary, 'Gemini 4 Hydrogen', now, 'zh-CN')
  assert.equal(zhGemini.window, '5 小时')
  assert.equal(zhGemini.resetLabel, '3h30 后')
  assert.equal(zhGemini.detail[0].name, '每周')
  assert.match(zhGemini.note, /5 小时/)

  const enClaude = quotaSummaryReading(summary, 'Claude Opus 5.5', now, 'en')
  assert.equal(enClaude.window, 'weekly')
  assert.equal(enClaude.detail[0].name, '5 hours')
  assert.match(enClaude.note, /does not apply/i)

  const zhClaude = quotaSummaryReading(summary, 'Claude Opus 5.5', now, 'zh-CN')
  assert.equal(zhClaude.window, '每周')
  assert.equal(zhClaude.detail[0].name, '5 小时')
  assert.match(zhClaude.note, /不适用/)
}
console.log('   ✓ Cotas localizadas em EN e ZH-CN.')

// 8. Sessão de ontem não conta como sessão de agora.
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hud-latest-'))
  const brain = path.join(home, 'brain')
  const write = (convId, at) => {
    const dir = path.join(brain, convId, '.system_generated', 'logs')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'transcript.jsonl')
    fs.writeFileSync(file, '{}\n')
    fs.utimesSync(file, at, at)
  }
  const old = new Date(Date.now() - 3 * 3600_000)
  const fresh = new Date(Date.now() - 5_000)
  write('conv-ontem', old)
  write('conv-hoje', fresh)

  assert.equal(latestConversationId([brain], 0), 'conv-hoje')
  assert.equal(latestConversationId([brain], Date.now() - 3600_000), 'conv-hoje')
  assert.equal(latestConversationId([brain], Date.now() - 60_000), 'conv-hoje', 'só a sessão desta execução')
  assert.equal(latestConversationId([brain], Date.now() + 60_000), null, 'sem sessão nova, nada aparece')

  fs.rmSync(home, { recursive: true, force: true })
}
console.log('   ✓ Abrir o app de novo não revive a sessão anterior.')

// 9. Janela de contexto de referência e overrides em config.json
{
  assert.deepEqual(resolveContextWindow('Gemini 4 Neon (XHigh)'), { window: 1_000_000, source: 'estimated' })
  assert.deepEqual(resolveContextWindow('Gemini 4 Argon (Medium)'), { window: 1_000_000, source: 'estimated' })
  assert.deepEqual(resolveContextWindow('Claude Opus 5.5 (Medium)'), { window: 200_000, source: 'estimated' })
  assert.deepEqual(resolveContextWindow('Claude Sonnet (1M)'), { window: 1_000_000, source: 'estimated' })
  assert.deepEqual(resolveContextWindow('GPT-OSS 120B'), { window: 128_000, source: 'estimated' })
  assert.deepEqual(resolveContextWindow('Unknown Custom Model'), { window: null, source: null })
  assert.deepEqual(resolveContextWindow(null), { window: null, source: null })

  // Override via config.json (`modelWindows`) tem precedência sobre estimativa embutida
  assert.deepEqual(
    resolveContextWindow('Gemini 4 Neon (High)', { modelWindows: { 'Gemini 4 Neon': 256_000 } }),
    { window: 256_000, source: 'config' },
  )
  assert.deepEqual(
    resolveContextWindow('Gemini 4 Neon (XHigh)', { modelWindows: { 'Gemini 4 Neon Extra High': 512_000, 'Gemini 4 Neon': 256_000 } }),
    { window: 512_000, source: 'config' },
  )
  // Desativar fallback embutido mantém null sem config explícita
  assert.deepEqual(
    resolveContextWindow('Gemini 4 Neon (High)', { fallbackWindows: false }),
    { window: null, source: null },
  )
  assert.deepEqual(
    resolveContextWindow('Unknown Custom Model', { defaultWindow: 300_000 }),
    { window: 300_000, source: 'config' },
  )
}
console.log('   ✓ Fallback de janela de contexto por modelo e overrides validados.')

// 15. Modelo e esforço saem do id do transcript, não do rótulo da UI.
{
  assert.deepEqual(splitModelId('gemini-4-neon-xhigh'), {
    id: 'gemini-4-neon-xhigh',
    family: 'gemini-4-neon',
    effort: 'xhigh',
  })
  assert.deepEqual(splitModelId('gemini-pro-orchestrator'), {
    id: 'gemini-pro-orchestrator',
    family: 'gemini-pro-orchestrator',
    effort: null,
  })
  assert.equal(modelLabel('gemini-4-neon'), 'Gemini 4 Neon')
  assert.equal(modelLabel('claude-opus-5-5'), 'Claude Opus 5.5')
  assert.deepEqual(modelInfo('gemini-4-neon-xhigh'), { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon', effort: 'XHigh' })
  assert.deepEqual(modelInfo('Claude Opus 5.5 (Medium)'), { id: null, name: 'Claude Opus 5.5', effort: 'Medium' })
}
console.log('   ✓ Id do modelo vira nome legível e esforço separado.')

// 16. Task de background: começo, fim, modelo que a disparou e duração.
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-hud-tasks-'))
  const previousProfile = process.env.USERPROFILE
  const previousHome = process.env.HOME
  process.env.USERPROFILE = home
  process.env.HOME = home
  const conv = 'aaaabbbb-cccc-dddd-eeee-ffff00001111'
  const logs = path.join(home, '.gemini', 'antigravity', 'brain', conv, '.system_generated', 'logs')
  fs.mkdirSync(logs, { recursive: true })
  const steps = [
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T10:00:00Z', model: 'gemini-4-neon-xhigh' },
    {
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'RUNNING',
      created_at: '2026-12-01T10:00:05Z',
      content: `Tool is running as a background task with task id: ${conv}/task-2\nTask Description: python3 train.py --epochs 4`,
    },
    {
      step_index: 3,
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      created_at: '2026-12-01T10:02:05Z',
      content: `sender=${conv}/task-2 content=Task id "${conv}/task-2" finished with result: ok`,
    },
  ]
  fs.writeFileSync(path.join(logs, 'transcript.jsonl'), steps.map(step => JSON.stringify(step)).join('\n') + '\n')
  const task = taskIndex(conv).get(`${conv}/task-2`)
  assert.equal(task.status, 'done', 'mensagem do sistema encerra a task')
  assert.equal(task.model, 'gemini-4-neon-xhigh', 'modelo é o da resposta que disparou')
  assert.equal(task.title, 'python3 train.py --epochs 4')
  assert.equal(task.endedAtMs - task.startedAtMs, 120_000)
  process.env.USERPROFILE = previousProfile
  process.env.HOME = previousHome
}
console.log('   ✓ Task em segundo plano com tempo, modelo e esforço.')

// Planos sem limite de 5h: o painel precisa saber quais janelas existem.
assert.deepEqual(
  quotaLimits({ groups: [{ displayName: 'Gemini Models', buckets: [{ window: 'weekly' }] }] }),
  { fiveHour: false, weekly: true },
)
assert.deepEqual(
  quotaLimits({ groups: [{ displayName: 'Gemini Models', buckets: [{ window: '5h' }, { window: 'weekly' }] }] }),
  { fiveHour: true, weekly: true },
)
assert.equal(quotaLimits(null), null, 'sem resumo, não inventa janelas')
assert.equal(quotaLimits({ groups: [] }), null, 'sem grupo Gemini, não inventa janelas')
console.log('   ✓ Janelas do plano (com e sem limite de 5h).')

console.log('\n🎉 Métricas validadas.')
