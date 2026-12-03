import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { expandPath, findProfileRoot } from '../fsutil.js'

/**
 * Plugin-package integrity.
 *
 * Container updates and interrupted pnpm runs have been observed to delete
 * bundle directories while leaving package.json untouched ("package
 * unavailable"), and `pnpm install` can fail wholesale on peer-range parsing.
 * This rule therefore repairs without pnpm:
 *   - `file:` dependencies are copied back from their local source directory;
 *   - registry dependencies are fetched from package-lock.json's own
 *     `resolved` URL (npmjs host rewritten to the mirror) and extracted;
 *   - pnpm install is only a last resort, with its exit code recorded.
 * Zero work when everything resolves; content drift on file: deps syncs too.
 */
export function depIntegrity(rule, ctx) {
  const root = rule.root && rule.root !== 'profile' ? expandPath(rule.root) : findProfileRoot(ctx.cwd ?? process.cwd())
  const manifestPath = path.join(root, 'package.json')
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) } catch (e) {
    return { action: rule.optional === false ? 'error' : 'skipped', reason: 'manifest-unreadable', root, error: String(e?.message ?? e) }
  }
  const deps = Object.entries(manifest.dependencies ?? {})
  const nmDir = path.join(root, 'node_modules')
  const has = (name) => { try { return fs.statSync(path.join(nmDir, name, 'package.json')).isFile() } catch { return false } }
  const nmExists = fs.existsSync(nmDir)
  const missing = deps.filter(([name]) => !has(name)).map(([name]) => name)

  const registry = (rule.registry ?? ctx.registry ?? 'https://registry.npmmirror.com').replace(/\/+$/, '')
  const syncFileDeps = rule.syncFileDeps !== false
  const repairFileDeps = rule.repairFileDeps !== false
  const repairRegistryDeps = rule.repairRegistryDeps !== false
  const allowPnpmFallback = rule.allowPnpmFallback === true
  const results = []

  if (missing.length === 0) {
    if (syncFileDeps) {
      for (const [name, spec] of deps) {
        if (!String(spec).startsWith('file:')) continue
        const srcDir = path.resolve(root, String(spec).slice(5))
        const dstDir = path.join(nmDir, name)
        const srcMain = path.join(srcDir, 'lib', 'index.js')
        const dstMain = path.join(dstDir, 'lib', 'index.js')
        let a; let b
        try { a = fs.readFileSync(srcMain, 'utf8'); b = fs.readFileSync(dstMain, 'utf8') } catch { continue }
        if (a !== b) {
          if (ctx.dryRun) { results.push({ name, action: 'would-sync-from-local' }); continue }
          try {
            fs.rmSync(dstDir, { recursive: true, force: true })
            fs.cpSync(srcDir, dstDir, { recursive: true })
            results.push({ name, action: 'synced-from-local' })
          } catch (e) { results.push({ name, action: 'sync-failed', error: String(e?.message ?? e) }) }
        }
      }
    }
    if (results.length === 0) return { action: 'intact', root, checked: deps.length }
    return { action: 'synced', root, checked: deps.length, results }
  }

  let lock = null
  try { lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) } catch { lock = null }
  const stillMissing = []

  if (!nmExists) results.push({ name: '(node_modules)', action: 'missing-dir', note: 'whole dependency tree is gone' })
  if (lock === null) results.push({ name: '(package-lock.json)', action: 'missing', note: 'registry repair needs lockfile resolved URLs' })
  for (const name of missing) {
    const spec = String(manifest.dependencies[name] ?? '')
    try {
      if (spec.startsWith('file:')) {
        if (!repairFileDeps) throw new Error('repairFileDeps disabled')
        const srcDir = path.resolve(root, spec.slice(5))
        if (!fs.existsSync(path.join(srcDir, 'package.json'))) throw new Error(`local source missing: ${srcDir}`)
        if (ctx.dryRun) { results.push({ name, action: 'would-copy-from-local' }); continue }
        fs.rmSync(path.join(nmDir, name), { recursive: true, force: true })
        fs.cpSync(srcDir, path.join(nmDir, name), { recursive: true })
        results.push({ name, action: 'copied-from-local' })
        continue
      }
      if (/^https?:\/\//.test(spec)) {
        if (!repairRegistryDeps) throw new Error('repairRegistryDeps disabled')
        if (ctx.dryRun) { results.push({ name, action: 'would-fetch', url: spec }); continue }
        const dest = path.join(nmDir, name)
        fs.mkdirSync(dest, { recursive: true })
        const tmpTar = path.join(nmDir, `.envguard-${name.replace(/[^a-z0-9]+/gi, '_')}.tgz`)
        execFileSync(process.execPath, ['-e', `
          const fs = require('node:fs');
          fetch(${JSON.stringify(spec)}).then(async (r) => {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) throw new Error('not gzip');
            fs.writeFileSync(${JSON.stringify(tmpTar)}, buf);
          }).catch((e) => { console.error(e.message); process.exit(1); });
        `], { timeout: 180000 })
        execFileSync('tar', ['-xzf', tmpTar, '-C', dest, '--strip-components=1'], { timeout: 60000 })
        fs.rmSync(tmpTar, { force: true })
        results.push({ name, action: 'fetched-and-extracted', url: spec, source: 'remote-tarball' })
        continue
      }
      if (!repairRegistryDeps) throw new Error('repairRegistryDeps disabled')
      const entry = lock?.packages?.[`node_modules/${name}`]
      if (!entry?.resolved) throw new Error('no package-lock.json entry')
      const url = String(entry.resolved).replace('registry.npmjs.org', new URL(registry).host)
      if (ctx.dryRun) { results.push({ name, action: 'would-fetch', url }); continue }
      const dest = path.join(nmDir, name)
      const tmpTar = path.join(nmDir, `.envguard-${name.replace(/[^a-z0-9]+/gi, '_')}.tgz`)
      fs.mkdirSync(dest, { recursive: true })
      execFileSync(process.execPath, ['-e', `
        const fs = require('node:fs');
        fetch(${JSON.stringify(url)}).then(async (r) => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) throw new Error('not gzip');
          fs.writeFileSync(${JSON.stringify(tmpTar)}, buf);
        }).catch((e) => { console.error(e.message); process.exit(1); });
      `], { timeout: 180000 })
      execFileSync('tar', ['-xzf', tmpTar, '-C', dest, '--strip-components=1'], { timeout: 60000 })
      fs.rmSync(tmpTar, { force: true })
      results.push({ name, action: 'fetched-and-extracted', url })
    } catch (e) {
      results.push({ name, action: 'heal-failed', error: String(e?.message ?? e) })
      stillMissing.push(name)
    }
  }

  if (stillMissing.length && allowPnpmFallback && !ctx.dryRun) {
    const run = spawnSync('pnpm', ['install', '--prefer-offline', `--registry=${registry}`], {
      cwd: root, timeout: 180000, encoding: 'utf8',
    })
    const still = stillMissing.filter((name) => !has(name))
    results.push({ name: '(pnpm-fallback)', action: still.length ? 'repair-incomplete' : 'repaired', exitCode: run.status, still: still.length ? still : undefined })
    stillMissing.length = 0
    stillMissing.push(...still)
  }

  const action = stillMissing.length ? 'repair-incomplete' : results.length ? 'repaired' : 'intact'
  return { action, root, checked: deps.length, missing, results: results.length ? results : undefined, still: stillMissing.length ? stillMissing : undefined }
}
