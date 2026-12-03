#!/bin/sh
# env-guard-rescue — rebuild a broken profile even when the guard plugin itself
# is gone (chicken-and-egg: the plugin lives inside node_modules).
# Usage: sh /root/.dsh/hooks/env-guard-rescue.sh [profile-dir]
set -e
PROFILE="${1:-/root/.dsh/profiles/web}"
MIRROR="${ENVGUARD_REGISTRY:-https://registry.npmmirror.com}"
PNPM_WANT="${ENVGUARD_PNPM:-9.15.9}"
log() { printf '[rescue] %s\n' "$*"; }

# 1) pnpm must be the pinned version, not a corepack shim that resolves a new major
have=""
[ -f /usr/local/lib/node_modules/pnpm/package.json ] && have=$(node -p "require('/usr/local/lib/node_modules/pnpm/package.json').version" 2>/dev/null || echo "")
if [ "$have" != "$PNPM_WANT" ]; then
  log "installing pnpm@$PNPM_WANT from $MIRROR (current: ${have:-missing})"
  tmp=$(mktemp -d)
  node -e "fetch('$MIRROR/pnpm/-/pnpm-$PNPM_WANT.tgz').then(async r=>{if(!r.ok)throw new Error('HTTP '+r.status);const b=Buffer.from(await r.arrayBuffer());if(b[0]!==0x1f||b[1]!==0x8b)throw new Error('not gzip');require('fs').writeFileSync('$tmp/pnpm.tgz',b)}).catch(e=>{console.error(e.message);process.exit(1)})"
  tar -xzf "$tmp/pnpm.tgz" -C "$tmp"
  rm -rf /usr/local/lib/node_modules/pnpm
  cp -r "$tmp/package" /usr/local/lib/node_modules/pnpm
  rm -rf "$tmp"
fi
ln -sf ../lib/node_modules/pnpm/bin/pnpm.cjs /usr/local/bin/pnpm
log "pnpm $(/usr/local/bin/pnpm -v)"

# 2) registry + linker settings (pnpm 9 defaults to isolated -> plugins break)
mkdir -p "$PROFILE"
for line in "registry=$MIRROR" "node-linker=hoisted" "auto-install-peers=false" "strict-peer-dependencies=false"; do
  grep -qxF "$line" "$PROFILE/.npmrc" 2>/dev/null || printf '%s\n' "$line" >> "$PROFILE/.npmrc"
done

# 3) reinstall (non-interactive; purge allowed because the tree is already broken)
cd "$PROFILE"
log "pnpm install …"
/usr/local/bin/pnpm install --prefer-offline --config.confirmModulesPurge=false --reporter=append-only 2>&1 | tail -3

# 4) local file: plugins whose copy vanished (pnpm does not always recreate them)
for d in local/*/; do
  [ -f "$d/package.json" ] || continue
  name=$(node -p "require('./$d/package.json').name" 2>/dev/null) || continue
  if [ ! -f "node_modules/$name/package.json" ]; then
    log "restoring file: plugin $name"
    mkdir -p "node_modules/$name"
    cp -r "$d." "node_modules/$name/" 2>/dev/null || cp -r "$d"* "node_modules/$name/"
  fi
done

# 5) hand over to the guard for the rest (patch/npmrc/bili/deps/version pin)
if [ -f node_modules/dsh-env-guard/bin/cli.js ]; then
  log "running guard"; node node_modules/dsh-env-guard/bin/cli.js || true
else
  log "guard missing — copying from local source"
  mkdir -p node_modules/dsh-env-guard && cp -r local/dsh-env-guard/. node_modules/dsh-env-guard/
  node node_modules/dsh-env-guard/bin/cli.js || true
fi
log "done"
