import fs from 'node:fs'
import { expandPath, readText, writeAtomic, backupFile } from '../fsutil.js'

const pick = (files) => {
  for (const f of files) {
    const p = expandPath(f)
    const text = readText(p)
    if (text !== null) return { path: p, text }
  }
  return null
}

export function filePatch(rule, ctx) {
  if (!rule.match || !rule.replace) throw new Error('file-patch requires `match` and `replace`')
  if (rule.marker && readText(expandPath(rule.file ?? rule.files?.[0]))?.includes(rule.marker)) {
    return { action: 'ok', file: expandPath(rule.file ?? rule.files?.[0]) }
  }
  const hit = pick(rule.files ?? [rule.file])
  if (!hit) return { action: rule.optional === false ? 'error' : 'skipped', reason: 'file-missing' }
  if (rule.marker && hit.text.includes(rule.marker)) return { action: 'ok', file: hit.path }
  if (!hit.text.includes(rule.match)) {
    return { action: rule.optional === false ? 'error' : 'anchor-missing', file: hit.path }
  }
  const next = hit.text.replace(rule.match, rule.replace)
  if (ctx.dryRun) return { action: 'would-patch', file: hit.path }
  const backup = rule.backup === false ? null : backupFile(hit.path)
  writeAtomic(hit.path, next)
  return { action: 'patched', file: hit.path, backup }
}

export function fileWrite(rule, ctx) {
  if (typeof rule.content !== 'string') throw new Error('file-write requires string `content`')
  const file = expandPath(rule.file)
  const current = readText(file)
  if (current === rule.content) return { action: 'ok', file }
  if (ctx.dryRun) return { action: 'would-write', file }
  const backup = current !== null && rule.backup !== false ? backupFile(file) : null
  writeAtomic(file, rule.content)
  return { action: 'written', file, backup }
}

export function ensureLines(rule, ctx) {
  const lines = (rule.lines ?? []).filter((l) => typeof l === 'string' && l.length)
  if (lines.length === 0) throw new Error('ensure-lines requires non-empty `lines`')
  const files = (rule.files ?? [rule.file]).map(expandPath)
  const results = []
  for (const file of files) {
    const current = readText(file)
    if (current === null) {
      if (rule.createFile === false) { results.push({ file, action: 'skipped', reason: 'file-missing' }); continue }
      if (ctx.dryRun) { results.push({ file, action: 'would-write', missing: lines }); continue }
      writeAtomic(file, lines.join('\n') + '\n')
      results.push({ file, action: 'written', missing: lines })
      continue
    }
    const present = current.split(/\r?\n/)
    const missing = lines.filter((l) => !present.includes(l))
    if (missing.length === 0) { results.push({ file, action: 'ok' }); continue }
    if (ctx.dryRun) { results.push({ file, action: 'would-write', missing }); continue }
    const backup = rule.backup === false ? null : backupFile(file)
    const next = current.endsWith('\n') || current === '' ? current : current + '\n'
    writeAtomic(file, next + missing.join('\n') + '\n')
    results.push({ file, action: 'written', missing, backup })
  }
  return { action: results.every((r) => r.action === 'ok') ? 'ok' : 'written', results }
}

export function pathCheck(rule) {
  const file = expandPath(rule.path)
  const exists = fs.existsSync(file)
  const expect = rule.expect ?? 'exists'
  const good = expect === 'exists' ? exists : !exists
  return { action: good ? 'ok' : rule.optional === false ? 'error' : 'warn', path: file, exists, expect }
}
