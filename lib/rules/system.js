import fs from 'node:fs'
import path from 'node:path'
import { expandPath, readText, writeAtomic, globExpand } from '../fsutil.js'

const pidAlive = (pid) => {
  try { process.kill(pid, 0); return true } catch (e) { return e?.code === 'EPERM' }
}

const expandAll = (list) => (Array.isArray(list) ? list : [list]).filter(Boolean).map(expandPath)

/** Restore a whole file from its backup when the target disappeared. */
export function fileRestore(rule, ctx) {
  const file = expandPath(rule.file)
  if (fs.existsSync(file)) return { action: 'ok', file }
  const from = expandPath(rule.from ?? `${file}.envguard.bak`)
  const text = readText(from)
  if (text === null) {
    return { action: rule.optional === false ? 'error' : 'skipped', reason: 'no-backup', file, from }
  }
  if (ctx.dryRun) return { action: 'would-restore', file, from }
  writeAtomic(file, text)
  return { action: 'restored', file, from }
}

/**
 * Remove lock files left behind by a crashed host. The lock protocol used by
 * dsh-atomic-write stores the owner pid in the file; a dead pid means the
 * lock will never be released and every settings write waits out the 2 s
 * timeout. Non-numeric lock files are only removed after `maxAgeMs`.
 */
export function cleanStaleLocks(rule, ctx) {
  const patterns = rule.files ?? rule.globs ?? []
  if (!Array.isArray(patterns) || patterns.length === 0) throw new Error('clean-stale-locks requires `files`')
  const maxAgeMs = rule.maxAgeMs ?? 10 * 60 * 1000
  const results = []
  const seen = new Set()
  for (const pattern of patterns) {
    for (const file of globExpand(pattern)) {
      if (seen.has(file)) continue
      seen.add(file)
      let stat; try { stat = fs.statSync(file) } catch { continue }
      if (!stat.isFile()) continue
      const text = readText(file) ?? ''
      const pid = Number.parseInt(text.trim(), 10)
      const age = Date.now() - stat.mtimeMs
      const stale = Number.isFinite(pid) && pid > 0 ? !pidAlive(pid) : age > maxAgeMs
      const info = { file, pid: Number.isFinite(pid) ? pid : undefined }
      if (!stale) { results.push({ ...info, action: 'ok' }); continue }
      if (ctx.dryRun) { results.push({ ...info, action: 'would-remove' }); continue }
      try { fs.rmSync(file, { force: true }); results.push({ ...info, action: 'removed' }) } catch (e) {
        results.push({ ...info, action: 'error', error: String(e?.message ?? e) })
      }
    }
  }
  if (results.length === 0) return { action: 'skipped', reason: 'no-lock-files' }
  const removed = results.filter((r) => r.action === 'removed').length
  const bad = results.filter((r) => r.action === 'error')
  return { action: bad.length ? 'error' : removed ? 'cleaned' : 'ok', removed, results }
}

/** Remove leftover temp files from an interrupted atomic write. */
export function tmpCleanup(rule, ctx) {
  const dirs = (rule.dirs ?? rule.dir ?? []).flatMap((d) => globExpand(d))
  const pattern = rule.pattern ?? '^\\.(.+)\\.envguard-\\d+\\.tmp$'
  const re = new RegExp(pattern)
  const olderThanMs = rule.olderThanMs ?? 10 * 60 * 1000
  const results = []
  for (const dir of dirs) {
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const name of names.filter((n) => re.test(n))) {
      const file = path.join(dir, name)
      let stat; try { stat = fs.statSync(file) } catch { continue }
      if (Date.now() - stat.mtimeMs < olderThanMs) continue
      if (ctx.dryRun) { results.push({ file, action: 'would-remove' }); continue }
      try { fs.rmSync(file, { force: true }); results.push({ file, action: 'removed' }) } catch (e) {
        results.push({ file, action: 'error', error: String(e?.message ?? e) })
      }
    }
  }
  return { action: results.length ? 'cleaned' : 'ok', removed: results.filter((r) => r.action === 'removed').length, results: results.length ? results : undefined }
}

/** Report free space and inodes; a nearly full volume breaks every write. */
export function diskCheck(rule) {
  const target = expandPath(rule.path ?? '/')
  let st
  try { st = fs.statfsSync(target) } catch (e) { return { action: 'skipped', reason: 'statfs-unavailable', path: target } }
  const freeMB = Math.round((st.bavail * st.bsize) / 1024 / 1024)
  const totalMB = Math.round((st.blocks * st.bsize) / 1024 / 1024)
  const freeInodes = st.ffree
  const totalInodes = st.files
  const minFreeMB = rule.minFreeMB ?? 512
  const minFreeInodesPct = rule.minFreeInodesPct ?? 5
  const inodePct = totalInodes > 0 ? (freeInodes / totalInodes) * 100 : 100
  const problems = []
  if (freeMB < minFreeMB) problems.push(`free space ${freeMB} MB < ${minFreeMB} MB`)
  if (totalInodes > 0 && inodePct < minFreeInodesPct) problems.push(`free inodes ${inodePct.toFixed(1)}% < ${minFreeInodesPct}%`)
  return {
    action: problems.length === 0 ? 'ok' : rule.optional === false ? 'error' : 'warn',
    path: target, freeMB, totalMB, freeInodes, totalInodes, problems: problems.length ? problems : undefined,
  }
}

/** Check that a directory exists and is writable (volume ownership after an image change). */
export function dirCheck(rule) {
  const target = expandPath(rule.path)
  const exists = fs.existsSync(target)
  if (!exists && rule.create !== false) {
    if (rule.dryRun) return { action: 'would-create', path: target }
    try { fs.mkdirSync(target, { recursive: true }) } catch (e) { return { action: 'error', path: target, error: String(e?.message ?? e) } }
  }
  let writable = false
  try { fs.accessSync(target, fs.constants.W_OK); writable = true } catch { writable = false }
  const good = exists || rule.create !== false ? writable : false
  return { action: good ? 'ok' : rule.optional === false ? 'error' : 'warn', path: target, exists, writable }
}

/** Validate a JSON file; a corrupt file is quarantined and optionally restored. */
export function jsonValidate(rule, ctx) {
  const file = expandPath(rule.file)
  const text = readText(file)
  if (text === null) return { action: rule.optional === false ? 'error' : 'skipped', reason: 'file-missing', file }
  try { JSON.parse(text); return { action: 'ok', file } } catch (e) {
    if (rule.onInvalid !== 'restore-backup') return { action: 'warn', file, error: `invalid JSON: ${e.message}` }
    const from = expandPath(rule.from ?? `${file}.envguard.bak`)
    const backupText = readText(from)
    let valid = null
    if (backupText !== null) { try { JSON.parse(backupText); valid = backupText } catch { valid = null } }
    if (valid === null) return { action: 'error', file, error: `invalid JSON and no usable backup at ${from}` }
    if (ctx.dryRun) return { action: 'would-restore', file, from }
    const quarantine = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`
    fs.copyFileSync(file, quarantine)
    writeAtomic(file, valid)
    return { action: 'restored', file, from, quarantine }
  }
}
