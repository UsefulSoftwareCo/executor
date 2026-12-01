#!/usr/bin/env bash
# Builds the local executable as the release does (on the locked-down Bun runtime,
# fetched with gh, or taken from EXECUTOR_E2E_FETCHED_BUN_RUNTIME and checked against the same
# pinned digest), installs its tarball offline, and runs local scenarios against it.
# Usage: scripts/e2e-packaged/packaged-local.sh [--workers N] [keys=K1,K2 | title-regex]; with none, the scenarios scripts/e2e-packaged/released-selection.ts names for this flavour
set -euo pipefail
workers=2
if [ "${1:-}" = "--workers" ]; then workers=$2; shift 2; fi
selection=${1:-released:local}
root=$(git rev-parse --show-toplevel)
cd "$root"
pattern=$(node scripts/e2e-packaged/pattern.ts "$selection")
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "Unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac
platform=$(uname -s | tr '[:upper:]' '[:lower:]')
out=${E2E_PACKAGED_DIR:-$root/.local/e2e-packaged-local}
rm -rf "$out" && mkdir -p "$out"
bun_version=$(sed -n 's/^  BUN_VERSION: //p' .github/workflows/bun-runtime.yml)
release="bun-runtime-$bun_version-$(sha256sum < scripts/releases/bun-runtime/lockdown.patch | cut -c1-12)"
GITHUB_REPOSITORY=${GITHUB_REPOSITORY:-UsefulSoftwareCo/executor-next} \
  bash scripts/releases/bun-runtime/fetch.sh "$release" "bun-$platform-$arch" "$out/bun" "${EXECUTOR_E2E_FETCHED_BUN_RUNTIME:-}"
if [ ! -x packages/telemetry/dist/collector/executor-collector ]; then
  if [ "$platform" = darwin ]; then
    bun run collector:build
  else
    docker build -f apps/hosted/self-host/Dockerfile --target collector -t executor-collector-e2e .
    container=$(docker create executor-collector-e2e)
    mkdir -p packages/telemetry/dist
    docker cp "$container:/build/packages/telemetry/dist/collector" packages/telemetry/dist/collector
    docker rm "$container" > /dev/null
  fi
fi
bun install --frozen-lockfile
bun run e2e:prepare
EXECUTOR_BUN_RUNTIME="$out/bun/bun-$platform-$arch" bun run release:cli
tarball=$(ls -t .local/releases/*-"$platform-$arch"/executor-*-"$platform-$arch".tgz | head -1)
npm install --prefix "$out/installed" --ignore-scripts --offline "$root/$tarball"
EXECUTOR_E2E_LOCAL_ENTRY="$out/installed/node_modules/executor/executor" \
  node e2e/run.ts --target local --workers "$workers" --test-name "$pattern"
