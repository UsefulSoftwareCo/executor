export const isolatedApps = "executor_isolate_apps";
export const hasSwitchedAccounts = (cookies: Readonly<Record<string, string | undefined>>) =>
  cookies[isolatedApps] === "1" || cookies[`__Host-${isolatedApps}`] === "1";
