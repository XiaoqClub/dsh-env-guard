import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHome, readText, writeAtomic } from './fsutil.js'
import { filePatch, fileWrite, ensureLines, pathCheck } from './rules/file.js'
import { jsonSet } from './rules/json.js'
import { fileRestore, cleanStaleLocks, tmpCleanup, diskCheck, dirCheck, jsonValidate } from './rules/system.js'
import { depIntegrity } from './rules/deps.js'
import { pnpmOverridePin } from './rules/pnpm.js'
import { pnpmRuntime, depVersionCheck, pnpmVersionDiag } from './rules/runtime.js'

export const VERSION = '0.0.7'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/**
 * Rules for container deployments of DSH. Every rule is optional-by-default:
 * when the target file is absent the rule reports `skipped` instead of failing,
 * so the preset is safe on non-Docker hosts too.
 */
export function presetRules(preset, config) {
  if (preset !== 'docker') return []
  const appBoot = [
    '${DSH_APPBOOT_FILE}',
    // admin 变体把 DSH 装在 /opt/dsh（独立卷）
    '/opt/dsh/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
    '/usr/local/lib/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js',
  ]
  return [
    {
      id: 'appboot-root-include-fallback',
      kind: 'file-patch',
      description: 'Restore the dsh-app-boot root-include fallback that container updates overwrite (fixes "settings cannot be saved").',
      files: appBoot,
      marker: 'root-include fallback',
      match: 'const entry = bootstrapIncludes.get(ctx);',
      replace:
        'const entry = bootstrapIncludes.get(ctx) ?? (typeof ctx?.loader?.entries === "function" ? ctx.loader.entries().find((row) => row.options?.id === "include" && row.options?.name === "cordis:include") : void 0); /* [dshfix] root-include fallback */',
      optional: true,
    },
    {
      id: 'npm-registry-mirror',
      kind: 'ensure-lines',
      description: 'Keep the npm registry mirror in the host- and profile-level .npmrc.',
      files: ['${HOME}/.npmrc', '${DSH_HOME:}/profiles/web/.npmrc'],
      lines: [`registry=${config.registry ?? 'https://registry.npmmirror.com'}`],
      optional: true,
    },
    {
      id: 'billion-context-admin-relay',
      kind: 'json-set',
      description: 'Allow the bili panel (billion-context) to be used from a remote address.',
      file: '${HOME}/.config/billion-context/billion-context.json',
      path: ['security', 'adminRelay'],
      value: true,
      createFile: true,
      optional: true,
    },
    {
      id: 'plugin-package-integrity',
      kind: 'dep-integrity',
      description: 'Repair plugin packages deleted by interrupted pnpm runs; sync file: dependency copies.',
      root: 'profile',
      registry: config.registry ?? 'https://registry.npmmirror.com',
      repairFileDeps: true,
      repairRegistryDeps: true,
      syncFileDeps: true,
      allowPnpmFallback: true,
      optional: true,
    },
    {
      id: 'stale-lock-cleanup',
      kind: 'clean-stale-locks',
      description: 'Remove package.json.lock files left by a crashed host (they block every settings write for the 2 s lock timeout).',
      files: ['${DSH_HOME:}/profiles/*/package.json.lock'],
      optional: true,
    },
    {
      id: 'temp-file-cleanup',
      kind: 'tmp-cleanup',
      description: 'Delete leftover temp files from an interrupted atomic write.',
      dirs: ['${DSH_HOME:}/profiles/*', '${DSH_HOME:}', '${HOME}', '${HOME}/.config/billion-context'],
      optional: true,
    },
    {
      id: 'volume-writable',
      kind: 'dir-check',
      description: 'The profile volume must stay writable after an image update (ownership drift).',
      path: '${DSH_HOME:}/profiles/web',
      optional: true,
    },
    {
      id: 'disk-space',
      kind: 'disk-check',
      description: 'Warn when the filesystem holding the profile is nearly full (or out of inodes).',
      path: '${DSH_HOME:}',
      minFreeMB: 512,
      minFreeInodesPct: 5,
      optional: true,
    },
    {
      id: 'profile-npmrc-linker',
      kind: 'ensure-lines',
      description: 'Profile .npmrc must declare node-linker=hoisted: pnpm 9 defaults to the isolated linker, which leaves transitive deps unhoisted and every plugin fails to resolve (zod, yaml, react...).',
      file: '${DSH_HOME:}/profiles/web/.npmrc',
      lines: ['node-linker=hoisted', 'auto-install-peers=false', 'strict-peer-dependencies=false', 'ignore-workspace-root-check=true'],
      optional: true,
    },
    {
      id: 'pnpm-version-pin',
      kind: 'pnpm-runtime',
      description: 'Keep a known-good pnpm on the 9.x line installed and linked: 9.x patch/minor follow automatically, a new major is reported in diagnostics but never adopted silently (a new major changes the store layout). Corepack or a plugin repointing pnpm at a newer major prunes differently and can empty node_modules mid-update.',
      version: '9',
      optional: true,
    },
    {
      id: 'dependency-version-check',
      kind: 'dep-version-check',
      description: 'Report dependency versions that do not exist on the registry (e.g. a GitHub-only version written by an updater): the next pnpm install would delete node_modules and fail.',
      optional: true,
    },
    {
      id: 'pnpm-client-locale-override',
      kind: 'pnpm-override-pin',
      description: 'Keep pnpm.overrides[@deepseek-ai/dsh-client-locale] equal to the running host version so pnpm can resolve plugin graphs while the registry only ships prereleases. Auto-adapts on host upgrade: stable host -> override removed.',
      file: '${DSH_HOME:}/profiles/web/package.json',
      package: '@deepseek-ai/dsh-client-locale',
      optional: true,
    },
    {
      id: 'profile-manifest-valid',
      kind: 'json-validate',
      description: 'Profile package.json must stay parseable; restore its last good backup if a crash left it corrupt.',
      file: '${DSH_HOME:}/profiles/web/package.json',
      onInvalid: 'restore-backup',
      optional: true,
    },
    {
      id: 'billion-context-json-valid',
      kind: 'json-validate',
      description: 'Quarantine a corrupt billion-context config and restore its last good backup.',
      file: '${HOME}/.config/billion-context/billion-context.json',
      onInvalid: 'restore-backup',
      optional: true,
    },
  ]
}

const HANDLERS = {
  'file-patch': filePatch,
  'file-write': fileWrite,
  'file-restore': fileRestore,
  'ensure-lines': ensureLines,
  'json-set': jsonSet,
  'pnpm-override-pin': pnpmOverridePin,
  'pnpm-runtime': pnpmRuntime,
  'dep-version-check': depVersionCheck,
  'json-validate': jsonValidate,
  'clean-stale-locks': cleanStaleLocks,
  'tmp-cleanup': tmpCleanup,
  'disk-check': diskCheck,
  'dir-check': dirCheck,
  'dep-integrity': depIntegrity,
  'path-check': pathCheck,
}

const KIND_ORDER = ['json-validate', 'file-restore', 'clean-stale-locks', 'tmp-cleanup', 'file-patch', 'file-write', 'ensure-lines', 'pnpm-runtime', 'pnpm-override-pin', 'dep-version-check', 'json-set', 'disk-check', 'dir-check', 'dep-integrity', 'path-check']
const rank = (kind) => { const i = KIND_ORDER.indexOf(kind); return i === -1 ? KIND_ORDER.length : i }
const HEALED = new Set(['patched', 'written', 'set', 'repaired', 'synced-from-local', 'synced', 'restored', 'removed', 'cleaned'])

export function effectiveRules(config) {
  const rules = [...presetRules(config.preset, config)]
  const seen = new Set(rules.map((r) => r.id))
  for (const rule of config.rules ?? []) {
    if (!rule || typeof rule !== 'object') throw new Error('every rule must be an object')
    if (!HANDLERS[rule.kind]) throw new Error(`unknown rule kind: ${String(rule.kind)}`)
    if (rule.id && seen.has(rule.id)) throw new Error(`duplicate rule id: ${rule.id}`)
    if (rule.id) seen.add(rule.id)
    rules.push(rule)
  }
  return rules
}

const UPDATE_PROBES = [
  ['npm-mirror', 'https://registry.npmmirror.com/@deepseek-ai%2Fdsh/latest'],
  ['npm-official', 'https://registry.npmjs.org/@deepseek-ai%2Fdsh/latest'],
  ['github', 'https://github.com'],
]

async function probeUpdateSources() {
  const results = await Promise.allSettled(UPDATE_PROBES.map(async ([name, url]) => {
    const t0 = Date.now()
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(4000), headers: { accept: 'application/json' } })
      return { source: name, action: r.ok ? 'ok' : 'warn', http: r.status, ms: Date.now() - t0 }
    } catch (e2) {
      return { source: name, action: 'warn', ms: Date.now() - t0, error: String(e2?.cause?.code ?? e2?.message ?? e2).slice(0, 120) }
    }
  }))
  return results.map((r) => r.value ?? { source: '?', action: 'warn', error: String(r.reason).slice(0, 120) })
}

function collectDiagnostics(config) {
  const out = []
  const push = (name, fn) => {
    try { const r = fn(); out.push({ name, ...r }) } catch (e) { out.push({ name, action: 'error', error: String(e?.message ?? e) }) }
  }
  push('disk', () => diskCheck({ path: dshHome(), minFreeMB: 512, minFreeInodesPct: 5, optional: true }, {}))
  push('dsh-home-writable', () => {
    const fsmod = fs
    const target = dshHome()
    let writable = false
    try { fsmod.accessSync(target, fsmod.constants.W_OK); writable = true } catch { writable = false }
    return { action: writable ? 'ok' : 'warn', path: target, writable }
  })
  push('node-version', () => ({ action: process.versions.node.split('.')[0] >= 18 ? 'ok' : 'warn', node: process.versions.node }))
  push('env', () => ({ action: 'ok', DSH_HOME: process.env.DSH_HOME ?? '(default)', DSH_PORT: process.env.DSH_PORT ?? '(unset)' }))
  push('dsh-install', () => {
    const cands = [process.env.DSH_INSTALL_DIR, '/opt/dsh', '/usr/local', '/usr/lib']
    for (const base of cands.filter(Boolean)) {
      const p = path.join(base, 'lib/node_modules/@deepseek-ai/dsh/package.json')
      try {
        const v = JSON.parse(fs.readFileSync(p, 'utf8')).version
        return { action: 'ok', dir: base, version: v, variant: base === '/opt/dsh' ? 'admin' : 'slim/devtools' }
      } catch { /* next */ }
    }
    return { action: 'warn', note: 'no DSH install found in /opt/dsh|/usr/local|/usr/lib' }
  })
  push('docker-socket', () => {
    const sock = '/var/run/docker.sock'
    const hasSock = fs.existsSync(sock)
    let cli = null
    for (const p of [path.join(dshHome(), 'tools/dockercli/bin/docker'), '/usr/local/bin/docker', '/usr/bin/docker']) {
      try { fs.accessSync(p, fs.constants.X_OK); cli = p; break } catch { /* next */ }
    }
    return { action: hasSock && cli ? 'ok' : 'info', socket: hasSock, cli, note: hasSock ? undefined : '未挂载 docker.sock（宿主机 Docker 走 nas-docker/SSH 亦可）' }
  })
  push('pnpm-version', () => pnpmVersionDiag({}, {}))
  if (config.diagnostics !== false) {
    // sync wrapper: keep collectDiagnostics sync, stash the promise on the report
  }
  return out
}

/** Probe update sources in the background and merge the result into status.json (never blocks a run). */
function scheduleProbe(config) {
  probeUpdateSources().then((sources) => {
    const entry = { name: 'update-sources', action: sources.some((r) => r.action === 'ok') ? 'ok' : 'warn', sources }
    try {
      const file = path.join(dshHome(), 'env-guard', 'status.json')
      const current = JSON.parse(readText(file) ?? '{}')
      current.diagnostics = (current.diagnostics ?? []).filter((d) => d.name !== 'update-sources').concat(entry)
      writeAtomic(file, JSON.stringify(current, null, 2) + '\n')
    } catch { /* status.json busy — next pass retries */ }
  }).catch(() => { /* network down — recorded next pass */ })
}

export function runHeal(rawConfig, options = {}) {
  const config = rawConfig ?? {}
  const ctx = { dryRun: Boolean(config.dryRun), registry: config.registry, cwd: options.cwd ?? HERE }
  const report = {
    version: VERSION,
    at: new Date().toISOString(),
    pid: process.pid,
    dryRun: ctx.dryRun,
    preset: config.preset ?? 'docker',
    rules: [],
  }
  let rules = []
  try { rules = effectiveRules(config) } catch (e) {
    report.rules.push({ id: '(config)', kind: 'config', action: 'error', error: String(e?.message ?? e) })
    report.ok = false
    finish(report, config)
    return report
  }
  const ordered = [...rules].sort((a, b) => rank(a.kind) - rank(b.kind))
  for (const rule of ordered) {
    const id = rule.id || `${rule.kind}:${rule.file ?? rule.files?.[0] ?? rule.path ?? '?'}`
    try {
      const out = HANDLERS[rule.kind](rule, ctx) ?? {}
      report.rules.push({ id, kind: rule.kind, ...out })
    } catch (e) {
      report.rules.push({ id, kind: rule.kind, action: 'error', error: String(e?.message ?? e) })
    }
  }
  report.ok = !report.rules.some((r) => r.action === 'error' || r.action === 'repair-incomplete' || r.action === 'heal-failed')
  if (config.diagnostics !== false) {
    report.diagnostics = collectDiagnostics(config)
    scheduleProbe(config)
    if (report.diagnostics.some((d) => d.action === 'error')) report.ok = false
  }
  finish(report, config)
  return report
}

function finish(report, config) {
  report.healed = report.rules.filter((r) => HEALED.has(r.action)).map((r) => `${r.id}:${r.action}`)
  const dir = path.join(dshHome(), 'env-guard')
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2) + '\n')
    if (config.log !== false) {
      const line = `[${report.at}] pid=${report.pid} preset=${report.preset} dryRun=${report.dryRun} ok=${report.ok} healed=${report.healed.join(',') || '-'}\n`
      fs.appendFileSync(path.join(dir, 'env-guard.log'), line)
    }
  } catch { /* status is best-effort; never block boot */ }
}

export function summarize(report) {
  const healed = report.healed.length ? report.healed.join(', ') : 'nothing to heal'
  const bad = report.rules.filter((r) => r.action === 'error' || r.action === 'repair-incomplete')
  return `[env-guard] ok=${report.ok} ${healed}${bad.length ? ` | unresolved: ${bad.map((r) => `${r.id}:${r.action}`).join(', ')}` : ''}`
}
