export const CapabilityPaths = {
  accounts: (app: string, call: "token" | "owners" | "list" | "rejected") =>
    `/apps/${encodeURIComponent(app)}/accounts/${call}`,
  settings: (app: string) => `/apps/${encodeURIComponent(app)}/settings/read`,
  events: (app: string, call: "due" | "start" | "release" | "result") =>
    `/apps/${encodeURIComponent(app)}/events/${call}`,
  appEvents: (app: string) => `/apps/${encodeURIComponent(app)}/app-events/record`,
} as const;
