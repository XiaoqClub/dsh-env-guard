/**
 * dsh-env-guard — environment self-heal guard for DSH deployments.
 *
 * The heal pass runs twice on purpose:
 *   1. at module load, before cordis composes the plugin tree — this is what
 *      lets a restored app-boot patch take effect on the very next start;
 *   2. in apply(), with the validated config the profile handed us.
 *
 * Heal failures never abort boot; they are reported through the logger and
 * written to $DSH_HOME/env-guard/status.json.
 */
import { Config, normalizeConfig } from './schema.js'
import { runHeal, summarize } from './engine.js'

export const name = 'env-guard'
export { Config }

let lastReport = null
export const report = () => lastReport

export function apply(ctx, config) {
  const result = runHeal(config ?? normalizeConfig({}))
  lastReport = result
  const line = summarize(result)
  if (result.ok) ctx?.logger?.info?.(line)
  else ctx?.logger?.warn?.(line)
  return result
}

try {
  const early = runHeal(normalizeConfig({ diagnostics: false }))
  lastReport = early
  if (early.healed.length > 0) {
    process.emitWarning?.(summarize(early), { code: 'DSH_ENV_GUARD' })
  }
} catch (e) {
  process.emitWarning?.(`[env-guard] early pass failed: ${e?.message ?? e}`, { code: 'DSH_ENV_GUARD' })
}
