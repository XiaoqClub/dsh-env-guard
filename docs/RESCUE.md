# Rescue: rebuilding a profile when the guard cannot run

The guard is a plugin: it is loaded from `<profile>/node_modules/dsh-env-guard`. If an install
empties `node_modules`, the guard disappears with it — the repair tool is inside the thing
that broke. `scripts/env-guard-rescue.sh` breaks that cycle. It needs only `sh` and `node`.

```sh
sh scripts/env-guard-rescue.sh /root/.dsh/profiles/web
```

What it does, in order:

1. **pnpm** — if `<prefix>/lib/node_modules/pnpm` is missing or not the pinned version
   (`ENVGUARD_PNPM`, default `9.15.9`), download `pnpm-<v>.tgz` from the mirror
   (`ENVGUARD_REGISTRY`, default npmmirror), unpack it, and repoint `<prefix>/bin/pnpm`.
   This undoes a `corepack enable` that switched pnpm to a newer major.
2. **`.npmrc`** — append the lines pnpm needs in this layout: `registry=<mirror>`,
   `node-linker=hoisted`, `auto-install-peers=false`, `strict-peer-dependencies=false`.
3. **install** — `pnpm install --prefer-offline --config.confirmModulesPurge=false`. The purge
   confirmation is suppressed because the tree is already broken; there is nothing to keep.
4. **`file:` plugins** — for each `local/*/` package whose `node_modules/<name>` is missing,
   copy it back (pnpm does not always recreate `file:` links after a purge).
5. **hand over** — run `node node_modules/dsh-env-guard/bin/cli.js` so the remaining rules
   (app-boot patch, npmrc mirror, billion-context relay, dependency integrity, pnpm pin,
   version check) apply. If the guard is still missing, it is copied from `local/dsh-env-guard`.

Measured drill (this repo's own environment): `rm -rf node_modules` → script → **3.7 s**,
197 hoisted entries, guard `ok=true`.

## When to use it

- Plugin page shows every plugin as "package unavailable" and `node_modules` looks empty.
- `pnpm -v` reports a version you did not install (corepack fetched a new major).
- `pnpm install` stops at `The modules directory … will be removed and reinstalled from
  scratch. Proceed?` in a non-interactive context.

## What it deliberately does not do

- It never changes your dependency **versions** (that is your manifest's business).
- It never installs packages that are not in `package.json` + lockfile.
- It does not delete data or configuration outside `<profile>` and the pnpm install prefix.
