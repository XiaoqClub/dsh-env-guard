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

/**
 * Resolve the pnpm version to run.
 *   '9'      -> highest stable 9.x on the registry (patch/minor follow automatically)
 *   '9.15.9' -> exactly that
 *   'latest' -> dist-tags.latest
 * A major is never adopted silently: moving 9 -> 10 changes the store layout and the
 * lockfile semantics, so that stays a deliberate migration (reported by diagnostics).
 */
function resolvePnpmTarget(want, registry) {
  const spec = String(want ?? '9').trim()
  if (/^\d+\.\d+\.\d+/.test(spec)) return spec
  const major = spec === 'latest' ? null : (/^\d+$/.test(spec) ? Number(spec) : null)
  try {
    const out = execFileSync(process.execPath, ['-e', `
      fetch(${JSON.stringify(registry + '/pnpm')}).then(async (r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        const vs = Object.keys(j.versions || {}).filter((v) => !v.includes('-'));
        const major = ${major === null ? 'null' : major};
        if (major === null) return console.log(j['dist-tags'].latest);
        const pick = vs.filter((v) => Number(v.split('.')[0]) === major)
          .sort((a, b) => {
            const pa = a.split('.').map(Number); const pb = b.split('.').map(Number);
            return (pb[0] - pa[0]) || (pb[1] - pa[1]) || (pb[2] - pa[2]);
          })[0];
        console.log(pick || '');
      }).catch((e) => { console.error(e.message); process.exit(1); });
    `], { timeout: 30000, encoding: 'utf8' }).trim()
    return out || null
  } catch { return null }
}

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
  const wantSpec = String(rule.version ?? '9')
  const registry = (rule.registry ?? ctx.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '')
  const want = resolvePnpmTarget(wantSpec, registry) ?? '9.15.9'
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
    const deps = Object.entries(pkg.dependencies ?? {}).filter(([n, s]) => !String(s).startsWith('file:') && !String(s).startsWith('link:') && !/^https?:\/\//.test(String(s)))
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

/** Diagnostics: which pnpm is installed, what the registry offers, and whether a new major exists. */
export function pnpmVersionDiag(rule, ctx) {
  const registry = (rule.registry ?? ctx.registry ?? DEFAULT_REGISTRY).replace(/\/+$/, '')
  const prefix = expandPath(rule.prefix ?? '/usr/local')
  let installed = null
  try { installed = JSON.parse(readText(path.join(prefix, 'lib', 'node_modules', 'pnpm', 'package.json'))).version } catch {}
  let info = {}
  try {
    const out = execFileSync(process.execPath, ['-e', `
      fetch(${JSON.stringify(registry + '/pnpm')}).then(async (r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        const majors = [...new Set(Object.keys(j.versions || {}).filter((v) => !v.includes('-')).map((v) => Number(v.split('.')[0])))].sort((a, b) => b - a);
        console.log(JSON.stringify({ latest: j['dist-tags'].latest, newestMajor: majors[0] }));
      }).catch((e) => console.log(JSON.stringify({ error: String(e.message || e).slice(0, 120) })));
    `], { encoding: 'utf8', timeout: 25000 }).trim()
    info = JSON.parse(out || '{}')
  } catch (e) { info = { error: String(e?.message ?? e).slice(0, 120) } }
  const out = { installed, ...info }
  if (installed && info.newestMajor && Number(String(installed).split('.')[0]) < info.newestMajor) {
    out.action = 'info'
    out.note = `pnpm ${info.newestMajor}.x is out; staying on ${installed} because a new major changes the store layout — migrate deliberately`
  } else {
    out.action = 'ok'
  }
  return out
}
