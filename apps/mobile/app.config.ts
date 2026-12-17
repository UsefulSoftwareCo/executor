import type { ExpoConfig } from "expo/config";
import { withEntitlementsPlist } from "expo/config-plugins";

type AppVariant = "development" | "preview" | "production";

const variants = {
  development: { name: "Executor Dev", bundleIdentifier: "sh.executor.app.dev" },
  preview: { name: "Executor Preview", bundleIdentifier: "sh.executor.app.preview" },
  production: { name: "Executor", bundleIdentifier: "sh.executor.app" },
} as const satisfies Record<AppVariant, { name: string; bundleIdentifier: string }>;

const appVariant = parseVariant(process.env.APP_VARIANT);
const variant = variants[appVariant];

const personalTeamBundleIdentifier = process.env.EXECUTOR_IOS_PERSONAL_TEAM_BUNDLE_ID?.trim();
const personalTeam =
  personalTeamBundleIdentifier !== undefined && personalTeamBundleIdentifier !== "";
if (personalTeam && !/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/u.test(personalTeamBundleIdentifier)) {
  throw new Error("EXECUTOR_IOS_PERSONAL_TEAM_BUNDLE_ID must be a reverse-DNS identifier.");
}

// external: Apple grants the Critical Alerts entitlement on request; requesting it before then fails signing.
const criticalAlerts = process.env.EXECUTOR_IOS_CRITICAL_ALERTS === "1";

const bundleIdentifier = personalTeam ? personalTeamBundleIdentifier : variant.bundleIdentifier;

const config: ExpoConfig = {
  name: variant.name,
  slug: "executor",
  scheme: bundleIdentifier,
  version: "0.1.0",
  icon: "./assets/icon.png",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  platforms: ["ios", "android"],
  ios: {
    bundleIdentifier,
    supportsTablet: true,
    entitlements: personalTeam
      ? {}
      : {
          "com.apple.developer.usernotifications.time-sensitive": true,
          ...(criticalAlerts
            ? { "com.apple.developer.usernotifications.critical-alerts": true }
            : {}),
        },
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: variant.bundleIdentifier,
  },
  plugins: [
    "expo-router",
    "expo-secure-store",
    "expo-web-browser",
    ["expo-notifications", { enableBackgroundRemoteNotifications: true }],
    ["expo-build-properties", { ios: { deploymentTarget: "26.0" } }],
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    appVariant,
    criticalAlerts,
  },
};

// external: a personal Apple team cannot sign push, and the notifications plugin adds `aps-environment` whenever the package is installed.
export default personalTeam
  ? withEntitlementsPlist(config, (modConfig) => {
      delete modConfig.modResults["aps-environment"];
      return modConfig;
    })
  : config;

function parseVariant(value: string | undefined): AppVariant {
  switch (value) {
    case "development":
    case "preview":
    case "production":
      return value;
    case undefined:
      return "production";
    default:
      throw new Error("APP_VARIANT must be development, preview or production.");
  }
}
