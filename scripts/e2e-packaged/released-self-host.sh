#!/usr/bin/env bash
# Builds the self-hosted image exactly as released, copies what it ships (/app and
# executor-host) into one directory, and runs self-host scenarios against it.
# Usage: scripts/e2e-packaged/released-self-host.sh [--workers N] [keys=K1,K2 | title-regex]; with none, the scenarios scripts/e2e-packaged/released-selection.ts names for this flavour
set -euo pipefail
workers=2
if [ "${1:-}" = "--workers" ]; then workers=$2; shift 2; fi
selection=${1:-released:self-host}
root=$(git rev-parse --show-toplevel)
cd "$root"
pattern=$(node scripts/e2e-packaged/pattern.ts "$selection")
version=${EXECUTOR_BUILD_VERSION:-0.0.0-e2e-$(git rev-parse --short HEAD)}
image=executor-self-host-e2e:$(git rev-parse --short HEAD)
out=${E2E_RELEASED_DIR:-$root/.local/e2e-released-self-host}
rm -rf "$out" && mkdir -p "$out/runtime"
docker build -f apps/hosted/self-host/Dockerfile --build-arg EXECUTOR_BUILD_VERSION="$version" -t "$image" .
container=$(docker create "$image")
trap 'docker rm -f "$container" > /dev/null' EXIT
docker cp "$container:/app/." "$out/runtime/"
docker cp "$container:/usr/local/bin/executor-host" "$out/runtime/executor-host"
bun install --frozen-lockfile
bun run e2e:prepare
EXECUTOR_E2E_SELF_HOST_RUNTIME="$out/runtime" node e2e/run.ts --target self-host --workers "$workers" --test-name "$pattern"
