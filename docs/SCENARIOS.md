# Failure scenario catalog (Symptom → Cause → Fix)

Search by symptom. ✅ = covered by the default `docker` preset; 🟡 = add one
rule in config; ⚠️ = diagnosed only, needs a human.

## A. Image / writable-layer replaced by an update

| # | Symptom | Cause | Handling |
|---|---|---|---|
| A1 | After an update settings cannot be saved; log says `profile reload requires the root Include entry`; `cordis.patch.yml` rolled back | `dsh-app-boot` in the image reverted, missing the root-include fallback | ✅ `appboot-root-include-fallback` (`file-patch`; refuses to write when the anchor is gone) |
| A2 | `npm install` hangs on `registry.npmjs.org` for tens of seconds | `/root/.npmrc` mirror reset with the writable layer | ✅ `npm-registry-mirror` (`ensure-lines`, host + profile) |
| A3 | bili panel reports "runs on loopback / adminRelay" from a remote address | `security.adminRelay` in `~/.config/billion-context/billion-context.json` lost | ✅ `billion-context-admin-relay` (`json-set`, one key, everything else byte-identical) |
| A4 | Another plugin's JSON config written into the writable layer is gone | Same class | 🟡 add `json-set` (`file` + `path` + `value`; `createFile: false` touches existing files only) |
| A5 | A patched host file came back stock | Image layer | 🟡 add `file-patch` (`files` candidates + `match/replace/marker`; reports `anchor-missing` instead of writing blind) |

## B. Plugin packages / dependency tree

| # | Symptom | Cause | Handling |
|---|---|---|---|
| B1 | "Package unavailable", `cannot resolve profile bundle`; the directory under `node_modules` is gone but `package.json` still lists it | Interrupted/hung pnpm deleted the bundle | ✅ `plugin-package-integrity`: `file:` deps copied from local source; registry deps fetched from `package-lock.json` `resolved` URLs |
| B2 | The whole `node_modules` disappeared (volume recreated) | Volume loss/mis-mount | ✅ same rule: reports `(node_modules) missing-dir`, then restores from the lockfile; without a lockfile see B3 |
| B3 | Repair reports `(package-lock.json) missing` | Lockfile lost; versions unknown | ⚠️ run `dsh plugin --profile web install` (resolves online) or restore the lockfile from backup |
| B4 | `pnpm install` aborts with `ERR_PNPM_NO_MATCHING_VERSION` | Range only satisfied by prereleases on the mirror | ✅ guard bypasses pnpm (tarball); manually use `--prefer-offline` or install from a packed tarball |
| B5 | `spawn pnpm ENOENT` | pnpm absent from PATH in the new image | ⚠️ diagnosed; `corepack enable pnpm` or point to a pnpm binary |
| B6 | A plugin is refused at install/enable with `engines.dsh` | Runtime outside the plugin's declared range | ⚠️ diagnose only; upgrade the plugin or use the documented exact-version exemption |
| B7 | Plugin page blank / client bundle missing | Client artifacts pruned under `node_modules/<pkg>` | 🟡 `file-restore` the package directory from backup, or reinstall that plugin |

## C. Crash leftovers / locks / temp files

| # | Symptom | Cause | Handling |
|---|---|---|---|
| C1 | Every settings save waits ~2 s then rolls back; `<profile>/package.json.lock` present | Host crashed; lock holds a dead pid | ✅ `stale-lock-cleanup` (dead pid → remove; live pid untouched) |
| C2 | `.<name>.envguard-<pid>.tmp` or half-written files pile up | Kill during an atomic write | ✅ `temp-file-cleanup` (older than 10 min only) |
| C3 | Orphaned pnpm process holding the lock/network | Process never exited | ⚠️ diagnosed; kill by hand (the guard does not kill processes) |

## D. Volume and environment

| # | Symptom | Cause | Handling |
|---|---|---|---|
| D1 | Every write fails with `EACCES`/`EROFS` | uid/gid changed after an image update; volume ownership drift | ✅ `volume-writable` reports `warn/error`; ⚠️ fixing needs a host-side `chown` |
| D2 | Intermittent write failures, `ENOSPC` | Disk or inodes exhausted (pnpm store, old images) | ✅ `disk-space` reports `warn/error`; `docker system prune`, clean the pnpm store |
| D3 | Custom `DSH_HOME` and the guard looks in the wrong place | Non-default path | 🟡 every path supports `${DSH_HOME:}`, `${HOME}`, `~`; set `dep-integrity.root` explicitly |
| D4 | Only one of several profiles (web/desktop/sdk) is broken | Rules pinned to one path | 🟡 use globs: `${DSH_HOME:}/profiles/*/...` (lock cleanup already does) |
| D5 | Clock drift breaks TLS / misdates logs | Container time | ⚠️ diagnosed via `env`/`node-version`; host NTP |

## E. Corrupt configuration / manifests

| # | Symptom | Cause | Handling |
|---|---|---|---|
| E1 | `<profile>/package.json` unparseable; boot fails | Crash wrote half a file | ✅ `profile-manifest-valid`: quarantines `.corrupt-<ts>` and restores `.envguard.bak` |
| E2 | `billion-context.json` corrupt | Same | ✅ `billion-context-json-valid` (quarantine + restore) |
| E3 | `cordis.patch.yml` fails YAML parse | Bad manual edit / crash | 🟡 no YAML parser by design (zero dependencies). Restore `cordis.patch.yml.envguard.bak` or remove the last edit and restart |
| E4 | Duplicate ids in `bundles`, or a disabled plugin re-enabled | Repeated manual edits/upgrades | ⚠️ report only — rewriting could lose your choices |

## G. Updates and checks

| # | Symptom | Cause | Handling |
|---|---|---|---|
| G1 | The "check for updates" page is all red: `npm: fetch failed: github: Client network socket disconnected…`, dot shows `0.2.2-rc.5 → ?` | The update sources (registry.npmjs.org / github.com) get their TLS cut mid-handshake by the transparent proxy — flaky network, not a config or plugin fault | ✅ the guard's `update-sources` diagnostic probes all three sources each pass into `status.json`, separating "network flake" from "config broken". Mitigation: retry later; pick npm as the preferred download source (npm reads `.npmrc`, which the guard keeps pointed at the mirror) |

| G2 | Install/upgrade fails with `ERR_PNPM_NO_MATCHING_VERSION @deepseek-ai/dsh-client-locale@>=0.2.2 <0.3.0-0` and packages get deleted ("package unavailable") | a plugin demands a stable `>=0.2.2` while the registry only ships `0.2.2-rc.x` prereleases | ✅ preset rule `pnpm-client-locale-override` (kind `pnpm-override-pin`) keeps `pnpm.overrides["@deepseek-ai/dsh-client-locale"]` **equal to the running host version**: prerelease host → pinned to it, stable host → override removed. It follows host upgrades and never leaves a stale pin. Measured install/upgrade: 0.8–2.5 s |
| G3 | `pnpm -v` suddenly reports a new major (e.g. 12.x); afterwards every plugin says "package unavailable" and `node_modules` is nearly empty | Something ran `corepack enable` / repointed `/usr/local/bin/pnpm` at the corepack shim. The new pnpm prunes differently, finds `.modules.yaml` mismatched, asks to remove and reinstall the whole modules directory — and a failing install leaves nothing behind | ✅ preset rule `pnpm-version-pin` (kind `pnpm-runtime`) reinstalls the pinned pnpm (9.15.9) from the mirror, repoints the bin and writes `packageManager`; `scripts/env-guard-rescue.sh` rebuilds the tree in seconds |
| G4 | An updater announces a version the registry does not have (e.g. it writes `dsh-skill-mcp-panel@2.3.16` while npm stops at `2.3.12`); the next install deletes `node_modules` then fails | GitHub-only version pinned into `package.json`: pnpm re-resolves, cannot find the version, and the tree is already gone | ✅ preset rule `dependency-version-check` (kind `dep-version-check`) reports the offending name/version before an install runs; fix = pin a version the registry has, or exclude that plugin from the updater |
| G5 | `node_modules` empty, the guard plugin itself is gone, nothing can self-heal | Chicken-and-egg: the repair tool lives inside the broken tree | ✅ `scripts/env-guard-rescue.sh` (standalone, sh + node): pins pnpm, writes `.npmrc` settings, installs, restores `file:` plugins, then runs the guard. `node-linker=hoisted` is required — pnpm 9 defaults to isolated and every plugin then fails to resolve `zod`/`yaml` |

## F. When nothing can be auto-fixed

1. Last report: `cat $DSH_HOME/env-guard/status.json` (per-rule `action`, backup paths).
2. History: `tail -50 $DSH_HOME/env-guard/env-guard.log`.
3. Rehearse: `node <pkg>/bin/cli.js --preset docker --dry-run --json` (writes nothing, reports `would-*`).
4. Roll back one file: `cp <file>.envguard.bak <file>` (first backup is pristine; later ones timestamped).
5. Guard not loaded (deleted/disabled): check `<profile>/node_modules/dsh-env-guard/lib/index.js`; restart the host; else `dsh plugin --profile web add file:<repo>`.
6. Any `action: "error"` in the report is exactly what still needs a human — everything else was handled.
