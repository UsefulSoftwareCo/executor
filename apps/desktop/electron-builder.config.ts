import type { Configuration } from "electron-builder";

const config: Configuration = {
  appId: "sh.executor.desktop",
  productName: "Executor",
  artifactName: "executor-desktop-${os}-${arch}.${ext}",
  directories: {
    output: "dist",
    // Static build inputs live in build/ (icon.png, entitlements.mac.plist).
    // Runtime resources staged at build time (the bundled executor CLI binary)
    // live in resources/ and are wired in via `extraResources` below.
    buildResources: "build",
  },
  files: ["out/**/*", "package.json"],
  extraResources: [
    {
      from: "resources/executor/",
      to: "executor/",
      filter: ["**/*"],
    },
  ],
  mac: {
    category: "public.app-category.developer-tools",
    // Do NOT pin `arch:` inside the target objects. The publish workflow's
    // matrix passes `--arm64` / `--x64` per leg; a config-level arch list
    // would override that flag and force every leg to build both archs from
    // a single per-leg bundled executor binary, shipping mismatched-arch DMGs (errno
    // -86 / EBADARCH on Apple Silicon). The CLI flag is the source of truth.
    target: ["dmg", "zip"],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    // electron-builder reads CSC_LINK / CSC_KEY_PASSWORD for the signing
    // identity and APPLE_API_KEY / APPLE_API_KEY_ID / APPLE_API_ISSUER
    // (set in publish-desktop.yml from repo secrets) to upload to Apple
    // for notarization. Without them the build fails; for an unsigned local
    // build use electron-builder.e2e.config.ts.
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    notarize: true,
    // Fail instead of shipping an unsigned app. The e2e config turns this off.
    forceCodeSigning: true,
    extendInfo: {
      // Shown in the macOS Automation consent prompt. Required alongside the
      // apple-events entitlement in entitlements.mac.plist: without the
      // usage string, tccd declines to prompt and denies silently.
      NSAppleEventsUsageDescription:
        "Executor runs local plugins that control apps like Messages on your behalf.",
    },
  },
  // Same arch rule as mac (see comment above): never pin `arch:` in the
  // target objects. The win/linux pins used to force both archs out of a
  // single x64 matrix leg, embedding an x64 executor binary inside the
  // "arm64" installers — DOA on linux-arm64, emulated on win-arm64. Each
  // workflow leg's --x64/--arm64 flag decides what gets built, so an arm64
  // artifact only exists once a leg stages an arm64 executor for it.
  win: {
    target: ["nsis"],
    // There is no Windows code-signing certificate yet, so these installers
    // ship unsigned, and this flag records that fact for the updater.
    //
    // Left at its `true` default, electron-builder writes a `publisherName`
    // into app-update.yml derived from the signing certificate's subject CN
    // (PublishManager.getAppUpdatePublishConfiguration, gated on
    // WinPackager.isForceCodeSigningVerification). electron-updater then
    // requires every downloaded installer to carry an Authenticode signature
    // matching that name and refuses the update otherwise
    // (NsisUpdater.verifySignature). An unsigned build that still claims a
    // publisher can therefore never update itself.
    //
    // With this false no `publisherName` is emitted, `verifySignature`
    // returns null early, and unsigned installers update as intended. It does
    // not disable signing: `isForceCodeSigningVerification` is only ever read
    // when computing the updater manifest.
    //
    // Delete this line when a real Windows certificate lands (signtoolOptions
    // or azureSignOptions); leaving it would keep verification off for a
    // signed build.
    verifyUpdateCodeSignature: false,
  },
  nsis: {
    oneClick: true,
    perMachine: false,
  },
  linux: {
    category: "Development",
    // The default comes from the package name, `@executor-jsdesktop`, which
    // electron-builder now refuses: v1.6.9 to v1.6.11 shipped without a Linux app.
    executableName: "executor-desktop",
    // deb and rpm also need a maintainer and have never shipped.
    target: ["AppImage"],
  },
  publish: {
    provider: "github",
    owner: "UsefulSoftwareCo",
    repo: "executor",
  },
};

export default config;
