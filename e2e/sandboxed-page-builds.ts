export const sandboxedPageBuildScenarios = {
  local: [
    "localAppsRecordsPageBuild",
    "localAppsPageBuildRegistryOnly",
    "localAppsSandboxedPageBuild",
    "localAppsPageBuildOutputBounded",
    "localAppsPageBuildOutputCapped",
    "localAppsPageInstallDiskLimit",
    "localAppsSandboxedPageBuildDiskLimit",
    "localAppsSandboxedPageBuildDetachedMemory",
    "localAppsPageBuildIsolation",
    "localAppsPageBuildHangHoldsOutput",
    "localAppsPageBuildHangIgnoresStop",
    "localAppsPageInstallHang",
    "localAppsPageBuildMeasuredWhileChanging",
  ],
  "self-host": [
    "selfHostAppsRecordsPageBuild",
    "selfHostAppsPageBuildConfined",
    "selfHostAppsPageBuildHangHoldsOutput",
    "selfHostAppsPageBuildHangIgnoresStop",
    "selfHostAppsPageInstallHang",
  ],
} as const;
