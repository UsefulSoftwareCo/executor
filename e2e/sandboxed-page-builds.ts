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
  ],
  "self-host": ["selfHostAppsRecordsPageBuild", "selfHostAppsPageBuildConfined"],
} as const;
