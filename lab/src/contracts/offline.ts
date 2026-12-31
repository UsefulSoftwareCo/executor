export const sharedOfflineEnvironment = {
  DO_NOT_TRACK: "1",
  ALCHEMY_TELEMETRY_DISABLED: "1",
  ASTRO_TELEMETRY_DISABLED: "1",
  EXECUTOR_SITE_STARS: "off",
  npm_config_update_notifier: "false",
} as const satisfies Readonly<Record<string, string>>;

export const offlineEnvironment = {
  ...sharedOfflineEnvironment,
  EXECUTOR_DISABLE_ANALYTICS: "1",
  EXECUTOR_CATALOG_URL: "off",
  EXECUTOR_NO_UPDATE_CHECK: "1",
  EXECUTOR_OP_PATH: "/nonexistent/op",
} as const satisfies Readonly<Record<string, string>>;

export const applyOfflineEnvironment = () => {
  Object.assign(process.env, offlineEnvironment);
};
