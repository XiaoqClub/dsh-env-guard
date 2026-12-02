#!/usr/bin/env node
/**
 * Standalone runner:  node bin/cli.js [--preset docker|none] [--dry-run]
 *                      [--config path/to/config.json] [--json]
 */
import fs from 'node:fs'
import { normalizeConfig } from '../lib/schema.js'
import { runHeal, summarize } from '../lib/engine.js'

const argv = process.argv.slice(2)
const arg = (flag) => {
  const i = argv.indexOf(flag)
  if (i === -1) return undefined
  const next = argv[i + 1]
  return next && !next.startsWith('--') ? next : true
}
const raw = {}
const configPath = arg('--config')
if (typeof configPath === 'string') Object.assign(raw, JSON.parse(fs.readFileSync(configPath, 'utf8')))
const preset = arg('--preset')
if (typeof preset === 'string') raw.preset = preset
if (argv.includes('--no-preset')) raw.preset = 'none'
if (argv.includes('--dry-run')) raw.dryRun = true

const report = runHeal(normalizeConfig(raw))
if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
else {
  console.log(summarize(report))
  for (const r of report.rules) {
    const extra = [r.file ?? r.path ?? r.root, r.reason, r.error].filter(Boolean).join(' ')
    if (r.action !== 'ok' || argv.includes('--verbose')) console.log(`  - ${r.id} [${r.kind}] ${r.action}${extra ? ' — ' + extra : ''}`)
  }
}
process.exitCode = report.ok ? 0 : 1
