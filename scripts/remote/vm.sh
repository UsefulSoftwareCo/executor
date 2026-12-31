#!/usr/bin/env bash
# The machine side of `bun run remote` (scripts/remote.ts). Runs on a boat.dev machine as `user`,
# which has passwordless sudo there. Never run it on a workstation.
#
#   vm.sh base                 install the pinned tools into /opt/xn (Node, bun, fonts and the
#                              Playwright system libraries), then warm the caches from the checkout
#                              in /tmp/xn/run: bun's package cache, its node_modules as one archive,
#                              the pinned Playwright browsers and the self-host Dockerfile's base
#                              images
#   vm.sh checkout TREE COMMIT BRANCH
#                              turn the files in /tmp/xn/run into a git repository whose HEAD is
#                              COMMIT, then apply /tmp/xn/patch when it is there
#   vm.sh prepare              unpack the node_modules archive, bun install from the warm cache, raise the inotify limits and make
#                              the network namespace the command runs in
#   vm.sh start SHARD SHARDS -- COMMAND...
#                              start COMMAND detached in /tmp/xn/run inside the namespace (outside
#                              it with REMOTE_NETWORK=allowed); prints its pid. Log /tmp/xn/job.log,
#                              exit status /tmp/xn/job.exit
#
# The namespace `xn` is the one scripts/no-network/netns.sh builds: loopback, and one veth whose
# only route is Docker's private range, so the command reaches containers it starts (the self-host
# lab) and nothing else, and the suite runners inside it record any attempt to reach further.
set -euo pipefail

XN=/opt/xn
WORK=/tmp/xn
RUN=$WORK/run
NODE_VERSION=v24.22.3
BUN_VERSION=1.4.4
NETNS=xn
COLLECTOR=packages/telemetry/collector
FONTS=(fonts-dejavu-core fonts-droid-fallback fonts-freefont-ttf fonts-ipafont-gothic fonts-liberation
  fonts-noto-color-emoji fonts-noto-mono fonts-tlwg-loma-otf fonts-unifont fonts-urw-base35 fonts-wqy-zenhei
  xfonts-base xfonts-cyrillic xfonts-scalable)

env_file() {
  cat <<EOF
export PATH=$XN/node/bin:$XN/bun/bin:$XN/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export BUN_INSTALL_CACHE_DIR=$XN/bun-cache
export PLAYWRIGHT_BROWSERS_PATH=$XN/ms-playwright
export npm_config_cache=$XN/npm-cache
export CARGO_HOME=$XN/cargo RUSTUP_HOME=$XN/rustup
EOF
}

log() { echo "remote: $*" >&2; }

base() {
  sudo mkdir -p "$XN" && sudo chown user:user "$XN"
  env_file > "$XN/env.sh"
  source "$XN/env.sh"
  if [[ "$(node --version 2>/dev/null)" != "$NODE_VERSION" || "$(command -v node)" != "$XN/node/bin/node" ]]; then
    log "node $NODE_VERSION"
    rm -rf "$XN/node" "$XN/node-$NODE_VERSION-linux-x64"
    curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz" | tar -xJ -C "$XN"
    mv "$XN/node-$NODE_VERSION-linux-x64" "$XN/node"
  fi
  if [[ "$(bun --version 2>/dev/null)" != "$BUN_VERSION" || "$(command -v bun)" != "$XN/bun/bin/bun" ]]; then
    log "bun $BUN_VERSION"
    rm -rf "$XN/bun" /tmp/bun-linux-x64 /tmp/bun.zip
    curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/bun-linux-x64.zip"
    (cd /tmp && unzip -q bun.zip)
    mkdir -p "$XN/bun/bin" && mv /tmp/bun-linux-x64/bun "$XN/bun/bin/bun" && rm -rf /tmp/bun-linux-x64 /tmp/bun.zip
  fi
  log "fonts and tools: ${FONTS[*]}"
  sudo DEBIAN_FRONTEND=noninteractive apt-get -qq -o Dpkg::Use-Pty=0 update
  sudo DEBIAN_FRONTEND=noninteractive apt-get -qq -o Dpkg::Use-Pty=0 install -y --no-install-recommends \
    "${FONTS[@]}" ffmpeg rsync git jq unzip xz-utils zstd iproute2 iptables util-linux perl-base >/dev/null
  cd "$RUN"
  local toolchain
  toolchain=$(sed -n 's/^channel *= *"\(.*\)"/\1/p' "$COLLECTOR/rust-toolchain.toml")
  if [[ ! -x $CARGO_HOME/bin/rustup ]]; then
    log "rustup"
    curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --no-modify-path --profile minimal --default-toolchain none >/dev/null
  fi
  log "rust $toolchain and the collector's crates"
  rustup toolchain install "$toolchain" --profile minimal -c rustfmt,clippy >/dev/null
  (cd "$COLLECTOR" && cargo fetch --locked -q)
  log "bun install (fills $BUN_INSTALL_CACHE_DIR)"
  bun install --frozen-lockfile
  log "electron's binary (bun skips its install script when the package comes from the cache)"
  (cd apps/local/desktop && node node_modules/electron/install.js)
  log "node_modules as one archive (a fresh machine reads one file, not $(find node_modules | wc -l))"
  find . -name node_modules -type d -prune -print0 | tar --null -T - -cf - | zstd -T0 -3 -q -o "$XN/node_modules.tar.zst" -f
  log "playwright browsers and system libraries"
  sudo env "PATH=$PATH" "PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH" node node_modules/playwright/cli.js install-deps chromium >/dev/null
  node node_modules/playwright/cli.js install chromium
  log "every image the suites build from or start (bun run images:pull), and the CI Dockerfiles' images"
  node scripts/images.ts pull ci/docker/*Dockerfile
  sudo fc-cache -f >/dev/null
  {
    echo "built $(date -u '+%F %T') UTC from $(git -C "$RUN" rev-parse HEAD 2>/dev/null || echo 'an archive')"
    echo "node $(node --version); bun $(bun --version); $(docker --version); $(rustc +"$toolchain" --version)"
    echo "playwright $(node -p 'require("./node_modules/playwright/package.json").version'): $(ls "$PLAYWRIGHT_BROWSERS_PATH" | tr '\n' ' ')"
    echo "fonts: $(fc-list : family | sort -u | wc -l) families"
    echo "bun cache: $(du -sh "$BUN_INSTALL_CACHE_DIR" | cut -f1); node_modules archive: $(du -sh "$XN/node_modules.tar.zst" | cut -f1)"
    echo "images: $(docker images --format '{{.Repository}}:{{.Tag}}' | tr '\n' ' ')"
  } > "$XN/versions.txt"
  cd /
  rm -rf "$WORK"
  cat "$XN/versions.txt"
}

checkout() {
  local tree=$1 commit=$2 branch=$3 got
  cd "$RUN"
  git init -q -b "$branch" .
  git config core.autocrlf false
  git add -A -f
  got=$(git write-tree)
  [[ $got == "$tree" ]] || { log "the files sent make tree $got, not the commit's tree $tree"; exit 3; }
  got=$(git hash-object -t commit -w --stdin < "$WORK/commit")
  [[ $got == "$commit" ]] || { log "the commit object sent hashes to $got, not $commit"; exit 3; }
  echo "$commit" > .git/shallow
  git update-ref "refs/heads/$branch" "$commit"
  git reset -q
  if [[ -s $WORK/patch ]]; then
    git apply --binary --whitespace=nowarn "$WORK/patch"
    log "applied the patch: $(git status --porcelain | wc -l) paths changed"
  fi
}

prepare() {
  source "$XN/env.sh"
  sudo sysctl -q -w fs.inotify.max_user_watches=1048576 fs.inotify.max_user_instances=8192
  cd "$RUN"
  local t0=$SECONDS
  if [[ -f $XN/node_modules.tar.zst ]]; then
    zstd -dc -T0 "$XN/node_modules.tar.zst" | tar -x
    log "node_modules archive unpacked: $((SECONDS - t0)) s"
  fi
  bun install --frozen-lockfile > "$WORK/install.log" 2>&1 || { tail -30 "$WORK/install.log" >&2; exit 97; }
  log "bun install done: $((SECONDS - t0)) s"
  if [[ -f apps/local/desktop/scripts/sandbox.ts ]]; then
    if [[ ! -x apps/local/desktop/node_modules/electron/dist/electron ]]; then
      (cd apps/local/desktop && node node_modules/electron/install.js) > "$WORK/electron.log" 2>&1 || { tail -30 "$WORK/electron.log" >&2; exit 97; }
      log "electron's binary installed: $((SECONDS - t0)) s"
    fi
    node apps/local/desktop/scripts/sandbox.ts >/dev/null || { echo "remote: could not prepare Electron's sandbox helper" >&2; exit 97; }
    log "electron's sandbox helper prepared: $((SECONDS - t0)) s"
  fi
  if [[ -f $COLLECTOR/Cargo.lock ]]; then
    (cd "$COLLECTOR" && cargo fetch --locked -q) || { echo "remote: cargo fetch for the collector failed" >&2; exit 97; }
    log "collector crates fetched: $((SECONDS - t0)) s"
  fi
  sudo bash "$RUN/scripts/no-network/netns.sh" up
}

start() {
  local shard=$1 shards=$2
  shift 2
  [[ ${1:-} == -- ]] && shift
  printf '%q ' "$@" > "$WORK/command"
  rm -f "$WORK/job.exit"
  mkdir -p "$WORK/out"
  setsid nohup env REMOTE_NETWORK="${REMOTE_NETWORK:-none}" bash "$0" job "$shard" "$shards" > "$WORK/job.log" 2>&1 < /dev/null &
  echo $!
}

job() {
  local shard=$1 shards=$2
  JOB_STATUS=1
  trap 'echo "$JOB_STATUS" > "$WORK/job.exit"' EXIT
  set +e
  local enter=(ip netns exec "$NETNS")
  [[ ${REMOTE_NETWORK:-none} == allowed ]] && enter=()
  sudo "${enter[@]}" setpriv --reuid=user --regid=user --init-groups \
    env -i HOME=/home/user USER=user LOGNAME=user SHELL=/bin/bash TERM=dumb LANG=C.UTF-8 \
    REMOTE_SHARD="$shard" REMOTE_SHARDS="$shards" REMOTE_OUT="$WORK/out" \
    bash -c 'source /opt/xn/env.sh && cd /tmp/xn/run && eval "exec $(cat /tmp/xn/command)"'
  JOB_STATUS=$?
}

mode=${1:?mode}
shift
case $mode in
  base) base ;;
  checkout) checkout "$@" ;;
  prepare) prepare ;;
  start) start "$@" ;;
  job) job "$@" ;;
  *) echo "vm.sh: unknown mode $mode" >&2; exit 2 ;;
esac
