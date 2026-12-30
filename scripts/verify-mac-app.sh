#!/usr/bin/env bash
# Fails unless every given .zip and .dmg holds an Executor.app that is signed by
# our Developer ID and notarized by Apple, with the notarization ticket attached.
#
# Usage: verify-mac-app.sh <version> <file.zip|file.dmg>...
set -euo pipefail

# The team and bundle id that installed apps accept updates from.
requirement='=identifier "sh.executor.desktop" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "A7SQ9BT93Y"'

version="$1"
shift
[ "$#" -gt 0 ] || { echo "::error::no files to verify"; exit 1; }

# Chained with && because `set -e` does nothing in a function called before `||`.
verify_app() {
  local app="$1" found
  codesign --verify --deep --strict --verbose=1 "$app" &&
    codesign --verify --strict -R "$requirement" "$app" &&
    xcrun stapler validate "$app" &&
    found=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$app/Contents/Info.plist") &&
    { [ "$found" = "$version" ] || { echo "::error::$app is version $found, not $version"; false; }; }
}

for file in "$@"; do
  echo "Verifying $file"
  dir=$(mktemp -d)
  case "$file" in
    *.zip)
      # Extract the way Squirrel does.
      ditto -x -k "$file" "$dir"
      status=0
      verify_app "$dir/Executor.app" || status=$?
      rm -rf "$dir"
      ;;
    *.dmg)
      hdiutil attach "$file" -nobrowse -readonly -mountpoint "$dir" >/dev/null
      # Detach even when a check fails, but keep the failure.
      status=0
      verify_app "$dir/Executor.app" || status=$?
      hdiutil detach "$dir" >/dev/null
      ;;
    *)
      echo "::error::unexpected file $file"
      exit 1
      ;;
  esac
  if [ "$status" -ne 0 ]; then
    echo "::error::$file is not a signed and notarized Executor $version"
    exit 1
  fi
done
