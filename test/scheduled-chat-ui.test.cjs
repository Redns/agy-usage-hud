// node test/scheduled-chat-ui.test.cjs [Playwright package] [Antigravity preload.js]
const { chromium } = require(process.argv[2] || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('Chinese HUD settings save both trigger modes and the MCP notice follows its disclosure', async () => {
  const ui = fs.readFileSync(path.join(__dirname, '../sidecars/usage_hud/ui.html'), 'utf8');
  const preload = fs.readFileSync(process.argv[3] || path.join(os.homedir(), '.gemini/antigravity/lib/node_modules/sidecar_sdk/preload.js'), 'utf8');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 862 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let settings = {
      enabled: false, mode: 'daily', times: [], timeZone: null, prompt: '', maxRetries: 3, retryDelaySeconds: 300,
    };
    await page.route('http://hud.test/**', route => {
      const request = route.request();
      const json = data => route.fulfill({ json: data });
      switch (new URL(request.url()).pathname) {
        case '/ui.html': return route.fulfill({ body: ui, contentType: 'text/html' });
        case '/preload.js': return route.fulfill({ body: preload, contentType: 'application/javascript' });
        case '/_sidecar/get-conversation-metadata': return json({ metadata: {} });
        case '/api/stats': return json({ hasSession: true, title: 'Fixture', context: { tokens: 100, window: 1000 }, mcp: [] });
        case '/api/activity': return json({ kind: 'idle', subagents: [] });
        case '/api/scheduled-chat':
          if (request.method() === 'POST') settings = request.postDataJSON();
          return json({ settings });
        default: return route.fulfill({ status: 204 });
      }
    });
    await page.goto('http://hud.test/ui.html?conversationId=fixture&lang=zh-CN');
    await page.getByText('Fixture', { exact: true }).waitFor();
    await page.locator('#context-title').click();
    const mcpEmpty = page.getByText('mcp_config.json 中未配置 MCP 服务器。', { exact: true });
    assert.equal(await mcpEmpty.isVisible(), false);
    await page.locator('#mcp-toggle').click();
    assert.equal(await mcpEmpty.count(), 1);
    assert.equal(await mcpEmpty.isVisible(), true);
    await page.locator('#mcp-toggle').click();
    assert.equal(await mcpEmpty.isVisible(), false);

    await page.getByText('定时对话设置', { exact: true }).click();
    await page.getByLabel('启用定时对话').check();
    await page.getByLabel('触发时间（HH:MM）').fill('09:00，13:00');
    await page.getByLabel('时区（IANA）').fill('Asia/Shanghai');
    await page.getByLabel('自定义提示词').fill('请只回复 OK');
    await page.getByLabel('最多重试次数').fill('2');
    await page.getByLabel('重试等待时间（秒）').fill('30');
    const save = page.getByRole('button', { name: '保存', exact: true });
    await save.click();
    await page.getByText('设置已保存。', { exact: true }).waitFor();
    assert.deepEqual(settings, {
      enabled: true, mode: 'daily', times: ['09:00', '13:00'], timeZone: 'Asia/Shanghai',
      prompt: '请只回复 OK', maxRetries: 2, retryDelaySeconds: 30,
    });
    await page.getByLabel('触发方式').selectOption('reset');
    assert.equal(await page.getByLabel('触发时间（HH:MM）').isVisible(), false);
    await Promise.all([
      page.waitForResponse(res => res.url().endsWith('/api/scheduled-chat') && res.request().method() === 'POST'),
      save.click(),
    ]);
    assert.equal(settings.mode, 'reset');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
