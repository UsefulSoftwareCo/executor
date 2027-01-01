#!/bin/sh
set -eu
cd "$(dirname "$0")/../../../.."
node packages/telemetry/scripts/build-collector.ts --install-toolchain
bun install --frozen-lockfile
bun run apps:build
bun run telemetry:build
node apps/local/server/testing/helper-lifetime.ts
