export const removalSteps = ["begin", "finish", "late"] as const;
export type RemovalStep = (typeof removalSteps)[number];

export interface RemovalAnswer {
  readonly keep: boolean;
  readonly saved?: boolean;
}
export interface GivenBack {
  readonly left: boolean;
}

export const CapabilityPaths = {
  accounts: (app: string, call: "token" | "owners" | "list" | "rejected") =>
    `/apps/${encodeURIComponent(app)}/accounts/${call}`,
  settings: (app: string) => `/apps/${encodeURIComponent(app)}/settings/read`,
  events: (app: string, call: "due" | "start" | "release" | "result") =>
    `/apps/${encodeURIComponent(app)}/events/${call}`,
  mayStart: (app: string) => `/apps/${encodeURIComponent(app)}/starts/allowed`,
  removal: (app: string, step: RemovalStep) => `/apps/${encodeURIComponent(app)}/removal/${step}`,
  kept: (app: string, step: "hold" | "give-back") => `/kept/${encodeURIComponent(app)}/${step}`,
  appEvents: (app: string) => `/apps/${encodeURIComponent(app)}/app-events/record`,
} as const;

export const ACCOUNT_LINE_HEADER = "x-apps-host-account-line";

const lineFields = ["waitedMs", "open", "waiting", "refused"] as const;

export type AccountLine = Readonly<Record<(typeof lineFields)[number], number>>;

export const accountLineHeader = (line: AccountLine): string =>
  lineFields.map((field) => Math.max(0, Math.round(line[field]))).join(",");

export const readAccountLine = (header: string | undefined): AccountLine | undefined => {
  if (header === undefined || !/^\d{1,9}(,\d{1,9}){3}$/u.test(header)) return undefined;
  const [waitedMs = 0, open = 0, waiting = 0, refused = 0] = header.split(",").map(Number);
  return { waitedMs, open, waiting, refused };
};
