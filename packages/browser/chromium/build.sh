#!/usr/bin/env bash
set -euo pipefail
browse=$(cd "${1:?Executor Browse source checkout}" && pwd)
src=$(cd "${2:?Chromium src after gclient sync and runhooks}" && pwd)
test "$(git -C "$browse" rev-parse HEAD)" = 87eafb39efd3e0163a351b35888f279adc8faa3a
test "$(git -C "$src" rev-parse HEAD)" = cabfd9f86d24cac5d80b14fe5922086df8517f4d
case "$(uname -sm)" in
  "Linux x86_64") platform=linux; gn=linux64; targets=(chrome squishy_host_unittests chrome_sandbox) ;;
  "Darwin arm64")
    xcrun metal --version >/dev/null
    platform=mac; gn=mac; targets=(chrome squishy_host_unittests) ;;
  *) echo "Use an arm64 Mac or x86-64 Linux builder" >&2; exit 1 ;;
esac

if [[ ! -f "$src/.malleable.stamp" ]]; then
  "$browse/browser/chromium/tools/apply-and-verify.sh" "$src" --dry-run
  "$browse/browser/chromium/tools/apply-and-verify.sh" "$src"
fi
cd "$src"
if ! grep -Fxq 'partition-proxies.patch' .malleable.stamp; then
  echo "Chromium tree predates per-partition proxies. Use a clean source tree." >&2
  exit 1
fi
out=out/ManagedBrowse
mkdir -p "$out"
cp "$browse/browser/chromium/args/$platform-release.gn" "$out/args.gn"
"buildtools/$gn/gn" gen "$out"
env -u GOROOT -u GOTOOLCHAIN third_party/ninja/ninja -C "$out" -j "${JOBS:-4}" "${targets[@]}"
"$out/squishy_host_unittests"
cd "$browse"
bun install --frozen-lockfile
bun run build:shell
cargo build --locked --release --bin sq
if [[ $platform == linux ]]; then
  release/browser/linux-package.sh --build "$src/$out" --out "$src/$out/bundle"
  release/browser/test-linux-package.sh "$src/$out/bundle/executor-browse-linux.tar.gz"
else
  app="$src/$out/Executor Browse.app"
  release/browser/bundle-runtime.sh "$app/Contents/Resources" "$app/Contents/Helpers"
fi
