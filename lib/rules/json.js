import fs from 'node:fs'
import path from 'node:path'
import { expandPath, readText, writeAtomic, backupFile, deepEqual } from '../fsutil.js'

const getPath = (obj, keys) => keys.reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), obj)
const setPath = (obj, keys, value) => {
  let cur = obj
  keys.forEach((k, i) => {
    if (i === keys.length - 1) cur[k] = value
    else {
      if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {}
      cur = cur[k]
    }
  })
}

export function jsonSet(rule, ctx) {
  const keys = Array.isArray(rule.path) ? rule.path : String(rule.path ?? '').split('.').filter(Boolean)
  if (keys.length === 0) throw new Error('json-set requires `path` (array or dotted string)')
  const file = expandPath(rule.file)
  const text = readText(file)
  let doc
  if (text === null) {
    if (rule.createFile === false) return { action: rule.optional === false ? 'error' : 'skipped', reason: 'file-missing', file }
    doc = {}
  } else {
    try { doc = JSON.parse(text) } catch (e) {
      return { action: 'error', file, error: `invalid JSON: ${e.message}` }
    }
  }
  if (deepEqual(getPath(doc, keys), rule.value)) return { action: 'ok', file, path: keys }
  if (ctx.dryRun) return { action: 'would-set', file, path: keys }
  const backup = text !== null && rule.backup !== false ? backupFile(file) : null
  setPath(doc, keys, rule.value)
  writeAtomic(file, JSON.stringify(doc, null, 2) + '\n')
  return { action: 'set', file, path: keys, backup }
}
