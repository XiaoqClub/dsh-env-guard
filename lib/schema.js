/**
 * Minimal Standard-Schema validator (https://standardschema.dev).
 *
 * Cordis accepts any Standard Schema as a plugin's `Config`; this file keeps
 * the package dependency-free so it installs from any registry without a
 * build step. Supported nodes: string / number / boolean / any / array /
 * object / literal, each with an optional `default`.
 */

const show = (v) => {
  try { return JSON.stringify(v) } catch { return String(v) }
}

function check(node, value, path) {
  if (value === undefined && 'default' in node) value = structuredClone(node.default)
  switch (node.type) {
    case 'any':
      if (value === undefined && !('default' in node)) return { issues: [{ message: 'required value is missing', path }] }
      return { value }
    case 'literal':
      return value === node.value ? { value } : { issues: [{ message: `expected ${show(node.value)} but got ${show(value)}`, path }] }
    case 'string':
      if (typeof value !== 'string') return { issues: [{ message: `expected a string but got ${show(value)}`, path }] }
      return { value }
    case 'number':
      if (typeof value !== 'number' || Number.isNaN(value)) return { issues: [{ message: `expected a number but got ${show(value)}`, path }] }
      return { value }
    case 'boolean':
      if (typeof value !== 'boolean') return { issues: [{ message: `expected a boolean but got ${show(value)}`, path }] }
      return { value }
    case 'array': {
      if (!Array.isArray(value)) return { issues: [{ message: `expected an array but got ${show(value)}`, path }] }
      const out = []
      const issues = []
      value.forEach((item, i) => {
        const r = check(node.item, item, [...path, i])
        if (r.issues) issues.push(...r.issues)
        else out.push(r.value)
      })
      return issues.length ? { issues } : { value: out }
    }
    case 'object': {
      if (value === undefined) value = {}
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { issues: [{ message: `expected an object but got ${show(value)}`, path }] }
      }
      const out = {}
      const issues = []
      for (const [key, child] of Object.entries(node.shape)) {
        const r = check(child, value[key], [...path, key])
        if (r.issues) issues.push(...r.issues)
        else if (r.value !== undefined) out[key] = r.value
      }
      // Unknown keys pass through untouched (forward compatible).
      for (const [key, v] of Object.entries(value)) if (!(key in node.shape)) out[key] = v
      return issues.length ? { issues } : { value: out }
    }
    case 'enum': {
      if (!node.values.includes(value)) return { issues: [{ message: `expected one of ${show(node.values)} but got ${show(value)}`, path }] }
      return { value }
    }
    default:
      return { issues: [{ message: `unknown schema node ${show(node.type)}`, path }] }
  }
}

const schema = (node) => ({
  '~standard': {
    version: 1,
    vendor: 'dsh-env-guard',
    validate: (value) => {
      const r = check(node, value, [])
      return r.issues ? { issues: r.issues } : { value: r.value }
    },
  },
  node,
})

export const S = {
  any: (o = {}) => schema({ type: 'any', ...o }),
  string: (o = {}) => schema({ type: 'string', ...o }),
  number: (o = {}) => schema({ type: 'number', ...o }),
  boolean: (o = {}) => schema({ type: 'boolean', ...o }),
  literal: (value) => schema({ type: 'literal', value }),
  enum: (values, o = {}) => schema({ type: 'enum', values, ...o }),
  array: (item, o = {}) => schema({ type: 'array', item: item.node ?? item, ...o }),
  object: (shape, o = {}) => {
    const normalized = {}
    for (const [k, v] of Object.entries(shape)) normalized[k] = v.node ?? v
    return schema({ type: 'object', shape: normalized, ...o })
  },
}

/** Rule envelope: per-kind required fields are enforced by the engine. */
export const Rule = S.object({
  id: S.string({ default: '' }),
  kind: S.enum([
    'file-patch', 'file-write', 'file-restore', 'ensure-lines', 'json-set', 'pnpm-override-pin', 'pnpm-runtime', 'dep-version-check',
    'json-validate', 'clean-stale-locks', 'tmp-cleanup', 'disk-check',
    'dir-check', 'dep-integrity', 'path-check',
  ]),
  description: S.string({ default: '' }),
})

export const Config = S.object({
  preset: S.enum(['docker', 'none'], { default: 'docker' }),
  dryRun: S.boolean({ default: false }),
  log: S.boolean({ default: true }),
  diagnostics: S.boolean({ default: true }),
  rules: S.array(S.any(), { default: [] }),
})

/** Validate+normalize a config object without a cordis context. */
export function normalizeConfig(raw = {}) {
  const r = Config['~standard'].validate(raw)
  if (r.issues) {
    const err = new Error('invalid config:\n' + r.issues.map((i) => `  - ${i.message} (at ${i.path.join('.')})`).join('\n'))
    err.issues = r.issues
    throw err
  }
  return r.value
}
