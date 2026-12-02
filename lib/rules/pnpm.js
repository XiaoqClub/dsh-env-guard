// pnpm-override-pin: keep the profile's pnpm.overrides aligned with the RUNNING host version.
//
// Why: some plugins declare a stable range (e.g. @deepseek-ai/dsh-client-locale >=0.2.2 <0.3.0-0)
// while the registry only ships prereleases (0.2.2-rc.5). pnpm then fails to resolve and deletes
// packages -> "package unavailable". A hard-coded pin would fight a future host upgrade, so this
// rule derives the pin from whichever @deepseek-ai/dsh is actually installed:
//   - host version is a prerelease -> override[name] = <that exact version>
//   - host version is stable       -> drop the override entirely (nothing to work around)
import fs from 'node:fs'
import path from 'node:path'
import { expandPath, readText, writeAtomic, backupFile } from '../fsutil.js'

const CANDIDATES = () => [
  process.env.DSH_INSTALL_PACKAGE,
  '/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json',
  '/usr/lib/node_modules/@deepseek-ai/dsh/package.json',
  '/app/node_modules/@deepseek-ai/dsh/package.json',
]

export function hostVersion() {
  if (process.env.DSH_HOST_VERSION) return process.env.DSH_HOST_VERSION
  for (const c of CANDIDATES()) {
    if (!c) continue
    try {
      const v = JSON.parse(readText(c)).version
      if (typeof v === 'string' && v) return v
    } catch {}
  }
  return null
}

export function pnpmOverridePin(rule, ctx) {
  const pkgPath = expandPath(rule.file)
  const name = rule.package ?? '@deepseek-ai/dsh-client-locale'
  const host = hostVersion()
  if (!host) return { action: 'skipped', note: `${name}: host version unknown` }
  let pkg
  try { pkg = JSON.parse(readText(pkgPath)) } catch { return { action: 'skipped', note: `${pkgPath}: not valid JSON` } }
  const want = host.includes('-') ? host : null
  const cur = pkg.pnpm?.overrides?.[name]
  if (want === null) {
    if (cur === undefined) return { action: 'ok', note: `${name}: no override needed (host ${host} is stable)` }
    if (ctx.dryRun) return { action: 'skipped', note: `would remove override ${name}=${cur} (host ${host} stable)` }
    backupFile(pkgPath)
    delete pkg.pnpm.overrides[name]
    if (Object.keys(pkg.pnpm.overrides).length === 0) delete pkg.pnpm.overrides
    if (pkg.pnpm && Object.keys(pkg.pnpm).length === 0) delete pkg.pnpm
    writeAtomic(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
    return { action: 'set', note: `removed override ${name} (host ${host} stable)` }
  }
  if (cur === want) return { action: 'ok', note: `${name} pinned to ${want}` }
  if (ctx.dryRun) return { action: 'skipped', note: `would pin ${name}=${want}` }
  backupFile(pkgPath)
  pkg.pnpm = pkg.pnpm ?? {}
  pkg.pnpm.overrides = pkg.pnpm.overrides ?? {}
  pkg.pnpm.overrides[name] = want
  writeAtomic(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
  return { action: 'set', note: `${name} pinned to ${want} (matches running host)` }
}
