# Changelog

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
