# Changelog

## 0.0.7 — 2026-12-04
- `billion-context-admin-relay` now **creates** `~/.config/billion-context/billion-context.json`
  when it is missing (`createFile: true`). Previously the rule was silently skipped on a fresh
  container — exactly when the bili panel's first fetch happens — which left the panel failing with
  `Failed to fetch /__bili/?embed=1`.
- `profile-npmrc-linker` also writes `ignore-workspace-root-check=true`, so `pnpm add <plugin>`
  from the plugin manager no longer aborts with
  `ERR_PNPM_ADDING_TO_ROOT` when the profile carries a `pnpm-workspace.yaml`.

## 0.0.6 — 2026-12-04
- Supports the **admin image variant**, where DSH lives in `/opt/dsh` (its own volume) instead of
  `/usr/local`: the app-boot patch now also probes `/opt/dsh/lib/node_modules/@deepseek-ai/dsh/`
  (and honours `DSH_INSTALL_DIR`), so the "settings cannot be saved" fix keeps working after the
  admin page switches DSH versions.
- New diagnostics: `dsh-install` (which install tree is in use, and its version/variant) and
  `docker-socket` (whether `/var/run/docker.sock` is mounted and which docker CLI is reachable).
  Both are informational only — nothing is changed.

## 0.0.5 — 2026-12-03
- `pnpm-version-pin` now pins a **major line** (`9`) instead of an exact patch: the highest 9.x
  on the registry is installed and followed automatically, while a new major (10/11/12…) is only
  reported (`diagnostics: pnpm-version`, level `info`) — never adopted silently, because a new
  major changes the store layout and lockfile semantics, which is what turned one `corepack`
  switch into an empty `node_modules`.
- `dep-integrity` now repairs `http(s)://…tgz` dependencies (GitHub tag tarballs) by fetching the
  URL directly; `dep-version-check` skips them (they are not registry versions).
- docs: how to take a version that only exists on GitHub (`pnpm` cannot use `github:` specs
  without a `git` binary — a plain tarball URL works and stays reproducible in the lockfile).
## 0.0.4 — 2026-12-03
- New rule kind `pnpm-runtime` (preset rule `pnpm-version-pin`): keeps a known-good pnpm
  (default 9.15.9) at `<prefix>/lib/node_modules/pnpm`, re-points `<prefix>/bin/pnpm` at it,
  and pins `packageManager` in the profile manifest. Corepack — or anything running
  `corepack enable` — silently repoints `/usr/local/bin/pnpm` at a newer pnpm major. pnpm 12
  prunes differently and its interactive "modules directory will be removed and reinstalled
  from scratch" prompt leaves an empty `node_modules` when the install then fails: exactly the
  "every plugin says package unavailable" state.
- New rule kind `dep-version-check` (preset rule `dependency-version-check`): every non
  `file:`/`link:` dependency version is looked up on the registry. A version that exists only
  on GitHub (an updater writing `2.3.16` while npm stops at `2.3.12`) makes the next
  `pnpm install` delete `node_modules` and then fail — now reported before it happens.
- New preset rule `profile-npmrc-linker`: the profile `.npmrc` must declare
  `node-linker=hoisted`. pnpm 9 defaults to the isolated linker, which leaves transitive
  dependencies unhoisted (`require("zod")` fails from every plugin directory).
- `scripts/env-guard-rescue.sh` + docs/RESCUE.md: standalone rebuild for the chicken-and-egg
  case where the guard itself went away with `node_modules`. Drill: delete the whole
  `node_modules`, run the script — 3.7 s to a working tree with 197 hoisted entries.
## 0.0.3 — 2026-12-02
- `pnpm-client-locale-override` is now **version-aware** (`pnpm-override-pin`): the pin is
  read from the running `@deepseek-ai/dsh` — prerelease host → pin that exact version;
  stable host → the override is removed. Upgrading the host no longer leaves a stale pin
  that would block newer plugins.
- `engines.dsh` widened to `>=0.2.1-rc.1 <1.0.0` so the guard keeps loading on future minor
  releases; every rule degrades to `skipped` with a note when its anchor moves upstream.

## 0.0.2 — 2026-12-02
- New preset rule `pnpm-client-locale-override`: pins `@deepseek-ai/dsh-client-locale`
  to `0.2.2-rc.5` in the profile's `pnpm.overrides`. Without it, `pnpm add` /
  `pnpm install` in a profile fails with `ERR_PNPM_NO_MATCHING_VERSION` because
  some plugins require a stable `>=0.2.2 <0.3.0-0` that the registry only
  publishes as prereleases — which is what made plugin installs and upgrades
  delete packages and leave bundles "package unavailable".

## 0.0.1 — 2026-12-02 (initial release)
- Declarative self-heal engine, twelve rule kinds: `file-patch`, `file-write`,
  `file-restore`, `ensure-lines`, `json-set`, `json-validate`,
  `clean-stale-locks`, `tmp-cleanup`, `disk-check`, `dir-check`,
  `dep-integrity`, `path-check` — zero dependencies, glob-aware,
  `${DSH_HOME:}` / `${HOME}` / `~` path expansion.
- Built-in `docker` preset (nine rules): app-boot root-include fallback (the
  "settings cannot be saved" fix), npm registry mirror, billion-context
  adminRelay, plugin package integrity repair, dead-pid profile-lock cleanup,
  temp-file cleanup, profile manifest / billion-context JSON quarantine and
  restore, volume writability, disk/inode headroom.
- `update-sources` diagnostic: probes npm mirror / npm official / github and
  records reachability in `status.json` (distinguishes network flakes from
  broken configuration).
- Environment diagnostics in every report: disk, DSH_HOME writability, Node
  version, key environment variables.
- Standard Schema `Config`, dsh bundle manifest, bilingual metadata
  (en / zh), icon, CLI (`dsh-env-guard --preset docker --dry-run --json`).
- docs/SCENARIOS.md + docs/SCENARIOS.zh.md: symptom → cause → fix catalog
  covering ~30 failure modes, including the cases the guard deliberately
  diagnoses instead of rewriting.
