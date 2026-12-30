export function applyRelease(text) {
  const release = JSON.parse(text);
  if (typeof release?.version !== "string" || release.version === "")
    throw new Error("runtime/release.json names no version");
  process.env.EXECUTOR_BUILD_VERSION = release.version;
  const analytics = release.analytics;
  if (analytics === undefined || analytics === null) return;
  if (typeof analytics.key !== "string" || typeof analytics.host !== "string")
    throw new Error(
      "runtime/release.json has malformed analytics settings: key and host must be strings",
    );
  process.env.EXECUTOR_POSTHOG_PUBLIC_KEY = analytics.key;
  process.env.EXECUTOR_POSTHOG_HOST = analytics.host;
}
