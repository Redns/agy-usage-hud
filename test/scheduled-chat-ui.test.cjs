// node test/scheduled-chat-ui.test.cjs [Playwright package] [Antigravity preload.js]
// HUD_CHROME=/path/to/chrome node test/scheduled-chat-ui.test.cjs playwright-core
const { chromium } = require(process.argv[2] || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('Chinese HUD shows the scheduled chats card, saves each change automatically and keeps the MCP disclosure working', async () => {
  const ui = fs.readFileSync(path.join(__dirname, '../sidecars/usage_hud/ui.html'), 'utf8');
  const preload = fs.readFileSync(process.argv[3] || path.join(os.homedir(), '.gemini/antigravity/lib/node_modules/sidecar_sdk/preload.js'), 'utf8');
  const browser = await chromium.launch({ executablePath: process.env.HUD_CHROME || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 862 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const settings = {
      enabled: true, timeZone: 'Asia/Shanghai', prompt: '', maxRetries: 3, retryDelaySeconds: 300,
      onlyWhenIdle: true, idleMinutes: 5, onlyWhenFresh: true, weeklyMinPercent: 0,
      triggers: [
        { id: 'daily-1', type: 'daily', enabled: true, times: ['09:00'], windows: [] },
        { id: 'reset-1', type: 'reset', enabled: true, times: [], windows: ['5h', 'weekly'] },
      ],
    };
    const limits = { fiveHour: true, weekly: true };
    const last = { status: 'sent', at: Date.now() - 3_600_000, attempt: 1, triggerId: 'daily-1' };
    let postCount = 0;
    let getCount = 0;
    page.on('request', request => {
      if (request.url().endsWith('/api/scheduled-chat') && request.method() === 'POST') postCount++;
    });
    const snapshot = () => ({
      settings, pending: null, last, lastBy: { 'daily-1': last },
      next: { 'daily-1': Date.now() + 3_600_000, 'reset-1': null }, quota: {},
    });
    await page.route('http://hud.test/**', route => {
      const request = route.request();
      const json = data => route.fulfill({ json: data });
      switch (new URL(request.url()).pathname) {
        case '/ui.html': return route.fulfill({ body: ui, contentType: 'text/html' });
        case '/preload.js': return route.fulfill({ body: preload, contentType: 'application/javascript' });
        case '/_sidecar/get-conversation-metadata': return json({ metadata: {} });
        case '/api/stats': return json({
          hasSession: true, title: 'Fixture', context: { tokens: 100, window: 1000 }, mcp: [],
          quota: { exposed: true, remainingPct: 80, consumedPct: 20, limits },
        });
        case '/api/activity': return json({ kind: 'idle', subagents: [] });
        case '/api/presence': return route.fulfill({ status: 204 });
        case '/api/scheduled-chat':
          if (request.method() === 'POST') {
            const body = request.postDataJSON();
            Object.assign(settings, body);
            return json({ ...snapshot(), settings: body });
          }
          getCount++;
          return json(snapshot());
        default: return route.fulfill({ status: 204 });
      }
    });
    const nextPost = () => page.waitForRequest(
      request => request.url().endsWith('/api/scheduled-chat') && request.method() === 'POST',
    );
    await page.goto('http://hud.test/ui.html?conversationId=fixture&lang=zh-CN');
    await page.getByText('Fixture', { exact: true }).waitFor();

    // O cartão fechado não tem selo: a contagem informa o estado.
    assert.equal(await page.locator('#schedule-badge').count(), 0);
    assert.match(await page.locator('#schedule-cd-h').innerText(), /^\d{2}h$/);
    assert.match(await page.locator('#schedule-cd-m').innerText(), /^\d{2}m$/);
    assert.match(await page.locator('#schedule-cd-s').innerText(), /^\d{2}s$/);
    assert.equal(await page.locator('#schedule-off').isVisible(), false);
    assert.equal(await page.locator('.schedule-chip').count(), 2);

    await page.locator('#context-title').click();
    const mcpEmpty = page.getByText('mcp_config.json 中未配置 MCP 服务器。', { exact: true });
    assert.equal(await mcpEmpty.isVisible(), false);
    await page.locator('#mcp-toggle').click();
    assert.equal(await mcpEmpty.count(), 1);
    assert.equal(await mcpEmpty.isVisible(), true);
    await page.locator('#mcp-toggle').click();
    assert.equal(await mcpEmpty.isVisible(), false);

    // A dica aparece junto do cursor no instante do hover e depois fica fixa.
    const cardBox = await page.locator('#schedule-card').boundingBox();
    await page.mouse.move(cardBox.x + 30, cardBox.y + 18);
    await page.waitForTimeout(450);
    const tooltip = page.locator('#hud-tooltip');
    assert.equal(await tooltip.isVisible(), true);
    assert.equal(await tooltip.innerText(), '查看定时对话设置');
    const firstTip = await tooltip.boundingBox();
    assert.ok(Math.abs(firstTip.x - (cardBox.x + 30 + 14)) < 4,
      `tooltip should appear next to the hover position (${firstTip.x})`);
    await page.mouse.move(cardBox.x + 140, cardBox.y + 18);
    await page.waitForTimeout(120);
    const secondTip = await tooltip.boundingBox();
    assert.ok(Math.abs(secondTip.x - firstTip.x) < 2,
      `tooltip should stay where it appeared (${firstTip.x} -> ${secondTip.x})`);
    await page.mouse.move(4, 4);

    // Expande o cartão: cada gatilho tem seu cartão, sem botão de salvar.
    await page.getByText('定时对话', { exact: true }).click();
    assert.equal(await page.locator('#schedule-detail').isVisible(), true);
    assert.equal(await page.locator('.trigger-card').count(), 2);
    assert.equal(await page.locator('.trigger-card [data-action=save]').count(), 0);

    // Alterar o horário salva sozinho (com debounce).
    const daily = page.locator('.trigger-card').nth(0);
    const [timeRequest] = await Promise.all([
      nextPost(),
      daily.locator('[data-field=times]').fill('09:00，13:00'),
    ]);
    assert.deepEqual(timeRequest.postDataJSON().triggers[0].times, ['09:00', '13:00']);

    // Um horário inválido não é enviado e mostra o aviso.
    const sent = postCount;
    await daily.locator('[data-field=times]').fill('25:00');
    await page.getByText('请检查设置值。', { exact: true }).waitFor();
    await page.waitForTimeout(900);
    assert.equal(postCount, sent);

    // Restaura um horário válido: o aviso some e o valor é salvo.
    await Promise.all([nextPost(), daily.locator('[data-field=times]').fill('09:00')]);

    // Desligar o interruptor geral troca a contagem por "未开启".
    const [offRequest] = await Promise.all([nextPost(), page.locator('#schedule-enabled').uncheck()]);
    assert.equal(offRequest.postDataJSON().enabled, false);
    await page.getByText('未开启', { exact: true }).waitFor();
    assert.equal(await page.locator('#schedule-countdown').isVisible(), false);
    const [onRequest] = await Promise.all([nextPost(), page.locator('#schedule-enabled').check()]);
    assert.equal(onRequest.postDataJSON().enabled, true);
    await page.locator('#schedule-countdown').waitFor();

    // A janela semanal também salva sozinha.
    const reset = page.locator('.trigger-card').nth(1);
    const [windowRequest] = await Promise.all([nextPost(), reset.locator('[data-window=weekly]').uncheck()]);
    assert.deepEqual(windowRequest.postDataJSON().triggers.find(trigger => trigger.type === 'reset').windows, ['5h']);

    // Adicionar e remover gatilhos continua imediato.
    const [addRequest] = await Promise.all([nextPost(), page.locator('#schedule-add-daily').click()]);
    assert.equal(addRequest.postDataJSON().triggers.length, 3);
    assert.equal(await page.locator('.trigger-card').count(), 3);
    const [deleteRequest] = await Promise.all([
      nextPost(),
      page.locator('.trigger-card').nth(2).locator('[data-action=delete]').click(),
    ]);
    assert.equal(deleteRequest.postDataJSON().triggers.length, 2);
    await page.waitForFunction(() => document.querySelectorAll('.trigger-card').length === 2);

    // A espera por ociosidade é configurável e desabilita o campo de minutos.
    await page.locator('#schedule-shared summary').click();
    assert.equal(await page.locator('#schedule-shared [name=onlyWhenFresh]').isChecked(), true);
    const [idleRequest] = await Promise.all([
      nextPost(),
      page.locator('#schedule-shared [name=onlyWhenIdle]').uncheck(),
    ]);
    assert.equal(idleRequest.postDataJSON().onlyWhenIdle, false);
    assert.equal(await page.locator('#schedule-shared [name=idleMinutes]').isDisabled(), true);
    const [freshRequest] = await Promise.all([
      nextPost(),
      page.locator('#schedule-shared [name=onlyWhenFresh]').uncheck(),
    ]);
    assert.equal(freshRequest.postDataJSON().onlyWhenFresh, false);

    // Piso da cota semanal também salva sozinho.
    const [weeklyRequest] = await Promise.all([
      nextPost(),
      page.locator('#schedule-shared [name=weeklyMinPercent]').fill('25'),
    ]);
    assert.equal(weeklyRequest.postDataJSON().weeklyMinPercent, 25);

    // Plano sem janela de 5h: os controles de 5h desaparecem.
    limits.fiveHour = false;
    await page.waitForTimeout(6500);
    assert.equal(await page.locator('#schedule-fresh-row').isVisible(), false);
    assert.equal(await page.locator('.trigger-card input[data-window="5h"]').count(), 0);

    // Recolhido, o cartão continua consultando o agendamento: a contagem não
    // pode congelar no zero quando o horário previsto passa (reset da cota).
    await page.getByText('定时对话', { exact: true }).click();
    await page.waitForTimeout(300);
    const pollsBefore = getCount;
    await page.waitForTimeout(6000);
    assert.ok(getCount > pollsBefore, `expected polling while collapsed (${pollsBefore} -> ${getCount})`);

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
