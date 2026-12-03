# dsh-env-guard

> [GitHub](https://github.com/xiaoqclub/dsh-env-guard) · Issues: https://github.com/xiaoqclub/dsh-env-guard/issues · License: MIT (© trong)

Environment self-heal guard for DeepSeek Harness (`dsh`) deployments.

Container images get replaced (Watchtower, `docker pull`, a fresh deploy). The
profile directory usually lives on a volume and survives; almost everything
else does not — patched host files come back from the image, `.npmrc` resets,
JSON settings written into the writable layer disappear, and an interrupted
`pnpm` run can leave plugin packages deleted while `package.json` still lists
them ("package unavailable"). `dsh-env-guard` runs a declarative heal pass on
every host start and puts those pieces back — idempotently, atomically, with a
backup of everything it touches.

## Install

```sh
dsh plugin --profile web add dsh-env-guard      # from a registry
# or, from a local checkout:
dsh plugin --profile web add file:/path/to/dsh-env-guard
```

Add the bundle to the profile (Plugin Manager → Plugins, or
`dsh.profile.bundles` in the profile `package.json`). The bundle patch inserts
one loader entry (`id: env-guard`); the heal pass runs at module load — before
cordis composes the tree — and again in `apply()`. Restart the host after the
first install (an unmanaged plugin is not hot-reloaded).

## Zero config

The default preset is `docker`, built for exactly this deployment shape. Every
rule is optional: if its target is absent it reports `skipped`, so the preset
is harmless on a plain `npm` checkout or another OS.

| Rule id | Kind | What it restores |
|---|---|---|
| `appboot-root-include-fallback` | `file-patch` | the `dsh-app-boot` root-include fallback line (otherwise profile reload fails with *profile reload requires the root Include entry* and settings cannot be saved) |
| `npm-registry-mirror` | `ensure-lines` | `registry=…` in `~/.npmrc` and `<profile>/.npmrc` |
| `billion-context-admin-relay` | `json-set` | `security.adminRelay: true` in `~/.config/billion-context/billion-context.json` (bili panel over a remote address) |
| `pnpm-override-pin` | keep `pnpm.overrides[x]` equal to the running host version |
| `pnpm-runtime` | keep a known-good pnpm **major line** installed and linked (`/usr/local/bin/pnpm`), follow its patch/minor upgrades, pin `packageManager`, and only *report* newer majors — corepack repointing pnpm at a new major empties `node_modules` |
| `dep-version-check` | report dependency versions the registry does not have (GitHub-only pins) before an install wipes the tree |
| `plugin-package-integrity` | `dep-integrity` | plugin package directories under `<profile>/node_modules`: `file:` deps copied from their local source, registry deps fetched from `package-lock.json`'s `resolved` URL, content drift on `file:` deps synced |

| `profile-manifest-valid` | `json-validate` | a corrupt `<profile>/package.json` (quarantine `.corrupt-<ts>`, restore `.envguard.bak`) |
| `billion-context-json-valid` | `json-validate` | same, for `billion-context.json` |
| `stale-lock-cleanup` | `clean-stale-locks` | dead-pid `profiles/*/package.json.lock` — the real cause of "settings cannot be saved" |
| `temp-file-cleanup` | `tmp-cleanup` | leftover `.envguard-<pid>.tmp` from an interrupted atomic write |
| `volume-writable` | `dir-check` | profile volume still writable after an image update (uid/gid drift → EACCES) |
| `disk-space` | `disk-check` | warns on low free space / inodes (ENOSPC fails every write) |

Set `preset: none` and declare your own rules instead. No rule can break the
environment: a missing target is `skipped`, a changed anchor is
`anchor-missing` (nothing written), every write is backed up first and atomic.
For anything not foreseen here, see the symptom→cause→fix catalog in
[docs/SCENARIOS.md](docs/SCENARIOS.md).

## Configuration

Override any key in `<profile>/cordis.patch.yml` (the loader replaces `config`
wholesale, it does not deep-merge):

```yaml
- id: env-guard
  name: 'dsh-env-guard'
  config:
    preset: docker          # docker | none
    dryRun: false           # true = report only, write nothing
    log: true               # append one line per pass to $DSH_HOME/env-guard/env-guard.log
    registry: https://registry.npmmirror.com
    rules:                  # extra rules, appended after the preset
      - id: my-patch
        kind: file-patch
        file: ${HOME}/some/file.js
        match: 'old line'
        replace: 'new line'
        marker: 'new line'
        optional: true
```

### Rule kinds

- **`file-patch`** — `files` (array, first readable wins) or `file`, plus
  `match` / `replace` / `marker`. Idempotent: if `marker` is present the rule
  reports `ok`; if `match` is absent it reports `anchor-missing` and writes
  nothing (upstream changed shape — a human should look). `backup: false` to
  skip the `.envguard.bak` copy.
- **`file-write`** — `file`, `content`. Rewrites the whole file when different.
- **`ensure-lines`** — `files`, `lines: [...]`. Appends missing lines only,
  keeps the rest of the file. `createFile: false` to never create it.
- **`json-set`** — `file`, `path` (array or dotted), `value`. Updates one key,
  keeps every other key byte-identical. `createFile: false` to only touch an
  existing file.
- **`dep-integrity`** — `root: profile` (auto-detected) or a path, plus
  `repairFileDeps`, `repairRegistryDeps`, `syncFileDeps`, `allowPnpmFallback`
  and `registry`. Never shells out to `pnpm` unless `allowPnpmFallback: true`
  and every other strategy failed.
- **`path-check`** — `path`, `expect: exists|absent`. Report-only.

### Status and logs

- `$DSH_HOME/env-guard/status.json` — the last report (per-rule action, backup
  paths, `ok`, plus a `diagnostics` block: disk, DSH_HOME writability, Node
  version, key env vars. Disable with `diagnostics: false`.).
- `$DSH_HOME/env-guard/env-guard.log` — one append-only line per pass.

Standalone run, e.g. from cron or a health-check:

```sh
node node_modules/dsh-env-guard/bin/cli.js --preset docker --dry-run --json
```

## Design notes

- **No dependencies, no build step.** The `Config` export is a hand-written
  [Standard Schema](https://standardschema.dev) validator, so the package
  installs from any registry and runs on plain Node ≥ 18.17.
- **Backups first.** Each patched/written file gets `<file>.envguard.bak` (the
  first backup is kept pristine; later ones are timestamped).
- **Atomic writes.** tmp + rename in the same directory; a crash never leaves a
  half-written file.
- **Never blocks boot.** Heal errors surface as log warnings and in
  `status.json`; they do not fail the fiber.
- **Anchor discipline.** `file-patch` refuses to guess: when the upstream line
  no longer matches, it reports `anchor-missing` instead of rewriting blind.

## Publishing

```sh
npm pack          # verify contents
npm publish       # or: git init && git remote add origin git+https://github.com/xiaoqclub/dsh-env-guard.git
```

Version compatibility is declared through `engines.dsh`
(`>=0.2.1-rc.1 <0.3.0`); update the range when targeting a newer runtime.

## License

MIT © trong

## Rescue script (when the guard itself is gone)

The guard lives in `<profile>/node_modules`, so a wiped tree removes the thing that would
have repaired it. `scripts/env-guard-rescue.sh` is standalone (shell + node): it pins pnpm,
writes the `.npmrc` linker settings, runs `pnpm install`, restores `file:` plugins from
`local/`, then hands over to the guard.

```sh
sh scripts/env-guard-rescue.sh /root/.dsh/profiles/web
```
