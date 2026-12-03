// Runtime pinning and pre-flight checks for package managers.
//
// Two failure modes this closes:
//  1. `corepack` (or a plugin) repoints /usr/local/bin/pnpm at whatever pnpm it
//     resolves — pnpm 12 prunes aggressively and a version bump in the middle of
//     an update can empty node_modules. The rule pins a known-good pnpm.
//  2. A profile dependency carries a version that exists only on GitHub (or not
//     at all). The next `pnpm install` re-resolves, deletes node_modules, then
//     fails — "package unavailable". The check reports it BEFORE an install runs.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { expandPath, readText, writeAtomic } from '../fsutil.js'

const DEFAULT_REGISTRY = 'https://registry.npmmirror.com'

function fetchTarball(url, dest) {
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    fetch(${JSON.stringify(url)}).then(async (r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const b = Buffer.from(await r.arrayBuffer());
      if (b[0] !== 0x1f || b[1] !== 0x8b) throw new Error('not gzip');
      fs.writeFileSync(${JSON.stringify(dest)}, b);
    }).catch((e) => { console.error(String(e.message || e)); process.exit(1); });
  `], { timeout: 180000, stdio: ['ignore', 'ignore', 'pipe'] })
}

/** Keep a known-good pnpm installed and wired to /usr/local/bin/pnpm. */
export function pnpmRuntime(rule, ctx) {
  const want = String(rule.version ?? '9.15.9')
  const registry = (rule.registry ?? ctx.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '')
  const prefix = expandPath(rule.prefix ?? '/usr/local')
  const dir = path.join(prefix, 'lib', 'node_modules', 'pnpm')
  const bin = path.join(prefix, 'bin', 'pnpm')
  const results = []
  let have = null
  try { have = JSON.parse(readText(path.join(dir, 'package.json'))).version } catch {}
  if (have !== want) {
    if (ctx.dryRun) return { action: 'skipped', note: `would install pnpm@${want} (current ${have ?? 'missing'})` }
    const tmp = `/tmp/.envguard-pnpm-${process.pid}`
    fs.rmSync(tmp, { recursive: true, force: true })
    fs.mkdirSync(tmp, { recursive: true })
    try {
      fetchTarball(`${registry}/pnpm/-/pnpm-${want}.tgz`, path.join(tmp, 'pnpm.tgz'))
      execFileSync('tar', ['-xzf', path.join(tmp, 'pnpm.tgz'), '-C', tmp], { timeout: 60000 })
      fs.rmSync(dir, { recursive: true, force: true })
      fs.mkdirSync(path.dirname(dir), { recursive: true })
      fs.cpSync(path.join(tmp, 'package'), dir, { recursive: true })
      results.push({ action: 'installed', pnpm: want, from: have ?? 'missing' })
    } catch (e) {
      return { action: 'error', note: `pnpm@${want} install failed: ${String(e?.message ?? e).slice(0, 160)}` }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  // symlink must point at the pinned install (corepack rewires it otherwise)
  try {
    const target = path.relative(path.dirname(bin), path.join(dir, 'bin', 'pnpm.cjs'))
    let cur = null
    try { cur = fs.readlinkSync(bin) } catch {}
    if (cur !== target) {
      if (!ctx.dryRun) {
        try { fs.rmSync(bin, { force: true }) } catch {}
        fs.symlinkSync(target, bin)
      }
      results.push({ action: 'relinked', target })
    }
  } catch (e) {
    results.push({ action: 'link-failed', error: String(e?.message ?? e).slice(0, 160) })
  }
  // pin corepack/shims via the profile manifest too
  const pmField = `pnpm@${want}`
  for (const manifest of (rule.manifests ?? [`\${DSH_HOME:}/profiles/web/package.json`]).map(expandPath)) {
    let doc
    try { doc = JSON.parse(readText(manifest)) } catch { continue }
    if (doc.packageManager === pmField) continue
    if (ctx.dryRun) { results.push({ action: 'would-pin-manifest', file: manifest, value: pmField }); continue }
    doc.packageManager = pmField
    writeAtomic(manifest, JSON.stringify(doc, null, 2) + '\n')
    results.push({ action: 'pinned-manifest', file: manifest, value: pmField })
  }
  const changed = results.filter((r) => r.action !== 'ok')
  return changed.length ? { action: 'set', results } : { action: 'ok', pnpm: want }
}

/**
 * Pre-flight: every dependency version must exist on the registry.
 * A version that only lives on GitHub makes the next pnpm install delete
 * node_modules and then fail. Report-only (never edits versions).
 */
export function depVersionCheck(rule, ctx) {
  const registry = (rule.registry ?? ctx.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '')
  const roots = (rule.roots ?? ['profile']).map((r) => (r === 'profile' ? expandPath('${DSH_HOME:}/profiles/web') : expandPath(r)))
  const report = []
  for (const root of roots) {
    let pkg
    try { pkg = JSON.parse(readText(path.join(root, 'package.json'))) } catch { continue }
    const deps = Object.entries(pkg.dependencies ?? {}).filter(([n, s]) => !String(s).startsWith('file:') && !String(s).startsWith('link:'))
    const list = deps.map(([n, s]) => ({ name: n, spec: String(s) }))
    if (list.length === 0) continue
    let out
    try {
      out = execFileSync(process.execPath, ['-e', `
        const fs = require('node:fs');
        const items = JSON.parse(process.argv[1]);
        const registry = process.argv[2];
        Promise.all(items.map(async (it) => {
          try {
            const r = await fetch(registry + '/' + encodeURIComponent(it.name).replace('%40', '@'), { signal: AbortSignal.timeout(8000) });
            if (!r.ok) return { ...it, ok: false, why: 'HTTP ' + r.status };
            const doc = await r.json();
            const vs = Object.keys(doc.versions || {});
            const bare = it.spec.replace(/^[~^=<>]+|[~^]$/g, '');
            const exact = /^\\d+\\.\\d+\\.\\d+/.test(bare) ? bare : null;
            if (exact) return { ...it, ok: vs.includes(exact), why: vs.includes(exact) ? null : 'version not on registry' };
            const latest = doc['dist-tags'] && doc['dist-tags'].latest;
            return { ...it, ok: true, latest };
          } catch (e) { return { ...it, ok: false, why: 'fetch failed' }; }
        })).then((rows) => console.log(JSON.stringify(rows.filter((r) => !r.ok))));
      `, JSON.stringify(list), registry], { timeout: 120000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      report.push({ root, action: 'warn', note: `version check failed: ${String(e?.message ?? e).slice(0, 120)}` })
      continue
    }
    const bad = JSON.parse(out.trim() || '[]')
    report.push({ root, action: bad.length ? 'warn' : 'ok', bad: bad.length ? bad : undefined })
  }
  return report.length ? { action: report.every((r) => r.action === 'ok') ? 'ok' : 'warn', results: report } : { action: 'skipped', reason: 'no-manifest' }
}
