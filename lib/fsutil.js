import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function expandPath(p) {
  if (!p) return p
  const home = os.homedir()
  const dshHome = process.env.DSH_HOME || path.join(home, '.dsh')
  return String(p)
    .replace(/\$\{DSH_HOME(?::([^}]*))?\}/g, (_, d) => dshHome || d || '')
    .replace(/\$\{HOME\}/g, home)
    .replace(/^~(?=$|[\\/])/, home)
}

export function readText(file) {
  try { return fs.readFileSync(file, 'utf8') } catch { return null }
}

export function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.envguard-${process.pid}.tmp`)
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, file)
}

/** Back up a file once; keep the first backup as the pristine copy. */
export function backupFile(file) {
  if (!fs.existsSync(file)) return null
  const first = `${file}.envguard.bak`
  if (!fs.existsSync(first)) {
    fs.copyFileSync(file, first)
    return first
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const kept = `${first}.${stamp}`
  fs.copyFileSync(file, kept)
  return kept
}

export function deepEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a && b && typeof a === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return false
    const ka = Object.keys(a); const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    return ka.every((k) => deepEqual(a[k], b[k]))
  }
  return false
}

export function findProfileRoot(start) {
  let dir = path.resolve(start ?? process.cwd())
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, 'cordis.yml'))) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'profiles', 'web')
}

export const dshHome = () => process.env.DSH_HOME || path.join(os.homedir(), '.dsh')

/** Segment-wise glob expansion (only '*' segments), dependency-free, keeps dotfiles. */
export function globExpand(pattern) {
  const expanded = expandPath(pattern)
  const absolute = expanded.startsWith('/')
  const segments = expanded.split(/[\\/]+/).filter(Boolean)
  let roots = [absolute ? '/' : '.']
  for (const seg of segments) {
    const next = []
    for (const root of roots) {
      if (!seg.includes('*')) { next.push(path.join(root, seg)); continue }
      const esc = seg.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
      const re = new RegExp('^' + esc + '$')
      try {
        for (const name of fs.readdirSync(root)) if (re.test(name)) next.push(path.join(root, name))
      } catch { /* directory missing — skip */ }
    }
    roots = next
  }
  return roots
}
