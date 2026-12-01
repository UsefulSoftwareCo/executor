const PAGE_BUILD_CONFIG = /^ui\/vite\.config\.(?:[cm]?[jt]s)$/u;

/**
 * Whether a new-format app's page is built by Executor itself at deploy: it has `ui/index.html`,
 * no build configuration of its own (`ui/vite.config.*`) and nothing already built under
 * `ui/dist/`. Every host decides this the same way, and the CLI leaves such a page to the host.
 */
export const takesBuiltInBuild = (paths: ReadonlyArray<string>) =>
  paths.includes("ui/index.html") &&
  !paths.some((path) => PAGE_BUILD_CONFIG.test(path) || path.startsWith("ui/dist/"));
