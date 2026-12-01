import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const source = fs.realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const sidecarDir = path.join('sidecars', 'usage_hud')
const windows = process.platform === 'win32'
const log = message => console.log(`[AGY UsageHUD] ${message}`)

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
const remove = target => fs.rmSync(target, { recursive: true, force: true })

function resolveDestination(input) {
  const requested = path.resolve(input)
  // Resolve existing ancestors, including junctions, before checking for overlaps.
  let parent = path.dirname(requested)
  while (!fs.existsSync(parent)) parent = path.dirname(parent)
  const dest = path.resolve(fs.realpathSync(parent), path.relative(parent, requested))
  const isWithin = (parent, child) => {
    const relative = path.relative(parent, child)
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
  }
  if (isWithin(source, dest) || isWithin(dest, source) || dest === path.parse(dest).root) {
    throw new Error(`Plugin directory overlaps the source checkout or is a filesystem root: ${dest}`)
  }
  return dest
}

function existingPlugin(dest) {
  const info = fs.lstatSync(dest, { throwIfNoEntry: false })
  if (!info) return false
  if (!info.isDirectory()) throw new Error(`Expected a normal plugin directory: ${dest}`)
  if (fs.readdirSync(dest).length === 0) return false
  const manifest = path.join(dest, 'plugin.json')
  if (!fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile() || readJson(manifest).name !== 'usage-hud') {
    throw new Error(`The destination contains files but has no UsageHUD manifest: ${dest}`)
  }
  return true
}

function pinNode(stage) {
  const sidecarFile = path.join(stage, sidecarDir, 'sidecar.json')
  const sidecar = readJson(sidecarFile)
  sidecar.command = process.execPath
  writeJson(sidecarFile, sidecar)

  if (windows && process.execPath.includes('%')) {
    throw new Error('Use a Node.js path without % or choose -UsePathNode for Windows hooks.')
  }
  const command = windows
    ? `"${process.execPath}"`
    : "'" + process.execPath.replaceAll("'", "'\\''") + "'"
  const hooksFile = path.join(stage, 'hooks.json')
  const hooks = readJson(hooksFile)
  for (const [event, entries] of Object.entries(hooks['usage-hud'])) {
    assert.ok(entries.length, `Missing hook handlers for ${event}`)
    for (const entry of entries) {
      for (const hook of entry.hooks ?? [entry]) {
        assert.ok(hook.command.startsWith('node '), `Unexpected hook command for ${event}`)
        hook.command = command + hook.command.slice(4)
      }
    }
  }
  writeJson(hooksFile, hooks)
}

async function verify(dest) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-usage-hud-check-'))
  let child
  try {
    const env = {
      ...process.env,
      HOME: profile,
      USERPROFILE: profile,
      APPDATA: profile,
      LOCALAPPDATA: profile,
      XDG_CONFIG_HOME: profile,
      XDG_DATA_HOME: profile,
      XDG_STATE_HOME: profile,
      ANTIGRAVITY_APP_DATA_DIR: profile,
      ANTIGRAVITY_EXECUTABLE_DATA_DIR: profile,
      ANTIGRAVITY_LS_LOG: '',
      ANTIGRAVITY_LS_ADDRESS: 'http://127.0.0.1:1',
      ANTIGRAVITY_SIDECAR_WEB_PORT: '0',
      USAGE_HUD_NO_INFO: '1',
    }
    const sidecar = readJson(path.join(dest, sidecarDir, 'sidecar.json'))
    const hooks = readJson(path.join(dest, 'hooks.json'))['usage-hud']
    for (const [hook, expected] of [
      [hooks.PreToolUse[0].hooks[0], { decision: 'allow' }],
      [hooks.Stop[0], { decision: 'stop' }],
    ]) {
      const result = spawnSync(hook.command, {
        shell: true, cwd: dest, env, input: '{}', encoding: 'utf8', timeout: 5000, windowsHide: true,
      })
      if (result.error) throw result.error
      assert.equal(result.status, 0, `Hook failed: ${hook.command}\n${result.stderr}`)
      assert.deepEqual(JSON.parse(result.stdout), expected)
    }

    child = spawn(sidecar.command, sidecar.args, {
      cwd: path.join(dest, sidecarDir), env, windowsHide: true,
    })
    let output = ''
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk })
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sidecar startup timed out.')), 8000)
      child.once('error', reject)
      child.once('exit', code => reject(new Error(`Sidecar exited with code ${code}. ${errors.trim()}`)))
      child.once('close', () => clearTimeout(timer))
      child.stdout.on('data', chunk => {
        output += chunk
        const match = output.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/)
        if (match) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
    })
    for (const route of ['/ui.html', '/api/stats', '/api/activity?lang=en', '/api/activity?lang=zh-CN']) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, 200, route)
      if (route === '/ui.html') assert.match(await response.text(), /AGY · UsageHUD/)
      else {
        const data = await response.json()
        if (route.startsWith('/api/activity')) assert.equal(data.kind, 'idle', route)
      }
    }
    log(`Verified Hooks and Sidecar HTTP endpoints with Node.js ${process.version}.`)
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close')
      child.kill()
      await closed
    }
    remove(profile)
  }
}

function lockDestination(dest) {
  const lock = path.join(path.dirname(dest), `.${path.basename(dest)}.deploy-lock`)
  try {
    fs.mkdirSync(lock)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Error(`Deployment lock exists: ${lock}. Check it for a previous installation if the installer was interrupted.`)
  }
  return lock
}

function updateInPlace(stage, dest, previous, files) {
  const createdDirectories = []
  const checkedDirectories = new Set([dest])
  const updatedFiles = []

  function ensureDirectory(dir) {
    if (checkedDirectories.has(dir)) return
    ensureDirectory(path.dirname(dir))
    const info = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!info) {
      fs.mkdirSync(dir)
      createdDirectories.push(dir)
    } else if (!info.isDirectory()) {
      throw new Error(`Expected a normal plugin directory: ${dir}`)
    }
    checkedDirectories.add(dir)
  }

  try {
    for (const file of files) {
      const target = path.join(dest, file)
      const incoming = path.join(stage, file)
      ensureDirectory(path.dirname(target))
      const info = fs.lstatSync(target, { throwIfNoEntry: false })
      let backup
      if (info) {
        if (!info.isFile()) throw new Error(`Expected a regular plugin file: ${target}`)
        if (fs.readFileSync(incoming).equals(fs.readFileSync(target))) continue
        backup = path.join(previous, file)
        fs.mkdirSync(path.dirname(backup), { recursive: true })
        fs.copyFileSync(target, backup)
      }
      fs.renameSync(incoming, target)
      updatedFiles.push({ target, backup })
    }
  } catch (error) {
    const rollbackErrors = []
    for (const { target, backup } of updatedFiles.reverse()) {
      try {
        if (backup) fs.renameSync(backup, target)
        else fs.unlinkSync(target)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    for (const dir of createdDirectories.reverse()) {
      try {
        fs.rmdirSync(dir)
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError([error, ...rollbackErrors],
        `Update failed: ${error.message}\nRollback was incomplete: ${rollbackErrors[0].message}\nRecovery files: ${path.dirname(previous)}`)
    }
    if (['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) {
      throw new Error(`Update could not replace a plugin file: ${error.message}\nClose Antigravity and other programs using the plugin, then retry.`)
    }
    throw error
  }
}

async function install(dest, options) {
  const parent = path.dirname(dest)
  fs.mkdirSync(parent, { recursive: true })
  const lock = lockDestination(dest)
  const stage = path.join(lock, 'plugin')
  const previous = path.join(lock, 'previous')
  let keepPrevious = false
  try {
    const hasPlugin = existingPlugin(dest)
    const entries = [
      'plugin.json', 'hooks.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'LICENSES', 'assets',
      'README.md', 'README.zh-CN.md', 'README.pt-BR.md', 'docs', sidecarDir, 'skills',
      'scripts/copy-handoff.mjs', 'scripts/hook-collector.mjs',
    ]
    for (const entry of entries) {
      fs.cpSync(path.join(source, entry), path.join(stage, entry), {
        recursive: true, filter: file => !/\.(tmp|log)$/i.test(file),
      })
    }
    const managedFiles = new Set(fs.readdirSync(stage, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => path.relative(stage, path.join(entry.parentPath, entry.name))))
    if (hasPlugin) {
      // Preserve local settings and other files outside the managed payload.
      fs.cpSync(dest, stage, { recursive: true, force: false, verbatimSymlinks: true })
    }
    if (!options['use-path-node']) pinNode(stage)
    if (options.lang) {
      const relativeConfig = path.join(sidecarDir, 'config.json')
      const configFile = path.join(stage, relativeConfig)
      const info = fs.lstatSync(configFile, { throwIfNoEntry: false })
      if (info && !info.isFile()) throw new Error('The Sidecar config.json must be a regular file.')
      const config = info ? readJson(configFile) : {}
      assert.ok(config && typeof config === 'object' && !Array.isArray(config), 'Invalid Sidecar config.json.')
      writeJson(configFile, { ...config, lang: options.lang })
      managedFiles.add(relativeConfig)
    }
    if (!options['no-verify']) await verify(stage)

    if (options.backup && hasPlugin) {
      const backupRoot = path.join(parent, `.${path.basename(dest)}-backups`)
      fs.mkdirSync(backupRoot, { recursive: true })
      const backup = fs.mkdtempSync(path.join(backupRoot, 'backup-'))
      fs.cpSync(dest, backup, { recursive: true, verbatimSymlinks: true })
      log(`Backup: ${backup}`)
    }
    const hadDirectory = hasPlugin || fs.existsSync(dest)
    let inPlace = false
    if (hadDirectory) {
      try {
        fs.renameSync(dest, previous)
      } catch (error) {
        if (!windows || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
        inPlace = true
      }
    }
    if (inPlace) {
      log('Windows is keeping the plugin directory in use. Updating its files in place.')
      try {
        // Publish the manifest after the rest of the payload is in place.
        managedFiles.delete('plugin.json')
        managedFiles.add('plugin.json')
        updateInPlace(stage, dest, previous, managedFiles)
      } catch (error) {
        keepPrevious = error instanceof AggregateError
        throw error
      }
    } else {
      try {
        fs.renameSync(stage, dest)
      } catch (error) {
        if (hadDirectory) {
          try {
            fs.renameSync(previous, dest)
          } catch {
            keepPrevious = true
            log(`Previous installation is available at ${previous}.`)
          }
        }
        throw error
      }
    }
    log(`Installed to ${dest}`)
    if (inPlace) log('Restart Antigravity to load the updated Sidecar.')
    log('Close and reopen the AGY - UsageHUD tab to load the updated page.')
    log('If the old UI remains, quit and restart Antigravity while idle.')
    log('Open Antigravity under this account and enable AGY - UsageHUD in Customizations > Installed.')
  } finally {
    if (!keepPrevious) remove(lock)
  }
}

try {
  const { values: options } = parseArgs({
    options: {
      dest: { type: 'string' },
      lang: { type: 'string' },
      backup: { type: 'boolean' },
      check: { type: 'boolean' },
      uninstall: { type: 'boolean' },
      'no-verify': { type: 'boolean' },
      'use-path-node': { type: 'boolean' },
    },
  })
  const dest = resolveDestination(options.dest)
  if (options.uninstall) {
    let removed = false
    if (fs.existsSync(path.dirname(dest))) {
      const lock = lockDestination(dest)
      try {
        if (existingPlugin(dest)) {
          fs.renameSync(dest, path.join(lock, 'previous'))
          removed = true
        }
      } finally {
        remove(lock)
      }
    }
    log(removed ? `Removed plugin: ${dest}` : `UsageHUD is not installed at ${dest}.`)
  } else if (options.check) {
    if (!existingPlugin(dest)) throw new Error(`UsageHUD is not installed at ${dest}.`)
    await verify(dest)
  } else {
    await install(dest, options)
  }
} catch (error) {
  console.error(`[AGY UsageHUD] ${error.message}`)
  process.exitCode = 1
}
