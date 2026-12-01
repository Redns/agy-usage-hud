import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const installer = fileURLToPath(new URL('../scripts/deploy-plugin.mjs', import.meta.url))

test('Windows updates UsageHUD while a process uses the Sidecar directory', {
  skip: process.platform !== 'win32',
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-deploy-test-'))
  const dest = path.join(root, 'usage-hud')
  const cwd = path.join(dest, 'sidecars', 'usage_hud')
  const config = path.join(cwd, 'config.json')
  const localFile = path.join(dest, 'local-settings.txt')
  const readConfig = () => JSON.parse(fs.readFileSync(config, 'utf8'))
  const install = (...flags) => {
    const result = spawnSync(process.execPath, [installer, '--dest', dest, ...flags], {
      encoding: 'utf8', timeout: 20_000, windowsHide: true,
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }

  let holder
  try {
    install('--no-verify')
    fs.writeFileSync(config, '{"lang":"en","defaultWindow":123456}')
    fs.writeFileSync(localFile, 'keep')
    holder = spawn(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'], {
      cwd, windowsHide: true,
    })
    await once(holder.stdout, 'data')

    assert.match(install('--lang', 'zh-CN', '--backup'), /Updating its files in place/)
    assert.deepEqual(readConfig(), { lang: 'zh-CN', defaultWindow: 123456 })
    assert.equal(fs.readFileSync(localFile, 'utf8'), 'keep')
    const backupRoot = path.join(root, '.usage-hud-backups')
    const [backup] = fs.readdirSync(backupRoot)
    assert.equal(JSON.parse(fs.readFileSync(path.join(backupRoot, backup, path.relative(dest, config)), 'utf8')).lang, 'en')
    install('--check')
    assert.ok(!fs.existsSync(path.join(root, '.usage-hud.deploy-lock')))
  } finally {
    if (holder?.pid && holder.exitCode === null && holder.signalCode === null) {
      const closed = once(holder, 'close')
      holder.kill()
      await closed
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})
