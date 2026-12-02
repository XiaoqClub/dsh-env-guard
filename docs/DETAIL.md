# dsh-env-guard — detail

## Why this exists

A DSH deployment that runs in a container under an auto-updater (Watchtower or
an equivalent) has two kinds of state:

- **Volume state** — `$DSH_HOME` (profiles, `node_modules`, credentials). It
  survives a container replacement, and it is where all durable configuration
  should live.
- **Image and writable-layer state** — files baked into the image, plus
  anything created at runtime under paths the image owns (`/root/.npmrc`,
  `/root/.config/...`, the global `node_modules` tree). A new image throws all
  of it away.

Everything this plugin restores was, at some point, lost in exactly that way:
a host file patched back to stock, a registry mirror reset, a JSON setting
gone, and — worst — plugin package directories deleted by an interrupted
package manager run while the manifest still referenced them.

## What a heal pass does

1. Expand `~`, `${HOME}` and `${DSH_HOME}` in every path.
2. Run each rule in order: `file-patch`, `file-write`, `ensure-lines`,
   `json-set`, `dep-integrity`, `path-check`.
3. Record a per-rule action: `ok` (nothing to do), `patched`, `written`, `set`,
   `repaired`, `synced-from-local`, `skipped`/`anchor-missing` (optional rule,
   target absent or shape changed), `error`, `repair-incomplete`.
4. Write `$DSH_HOME/env-guard/status.json` and append one line to
   `env-guard.log`.

`dryRun: true` performs steps 1–3 and reports `would-*` actions without
writing anything — use it to see what a restart would change.

## The `dep-integrity` strategy

Ordered, and deliberately pnpm-free:

1. **Present?** A dependency is present when
   `node_modules/<name>/package.json` is a file.
2. **`file:` dependency** — copy the local source directory back over the
   missing directory (`fs.cpSync`), then keep it in sync by comparing
   `lib/index.js` against the source.
3. **Registry dependency** — read `package-lock.json` →
   `packages["node_modules/<name>"].resolved`, rewrite the npmjs host to the
   configured mirror, fetch the tarball with the built-in `fetch`, check the
   gzip magic, extract with `tar --strip-components=1`.
4. **Last resort** — `pnpm install --prefer-offline` only when
   `allowPnpmFallback: true`; its exit code and any remaining missing names are
   reported.

Why not just run `pnpm install`? In practice it aborts wholesale on unresolvable
peer ranges (a prerelease-only dependency range is enough), and on a hoisted
`nodeLinker` it may skip re-creating a `file:` dependency directory that was
deleted. The lockfile's `resolved` URLs are exact and always work.

## Safety

- Backups: `<file>.envguard.bak` (first copy kept pristine, later timestamped).
- Atomic writes: temp file in the same directory, then `rename`.
- `file-patch` refuses to write when its `match` anchor cannot be found.
- See [SCENARIOS.md](SCENARIOS.md) for the symptom → cause → fix catalog.
- Nothing throws out of the heal pass; failures are reported, never fatal.
