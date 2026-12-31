import { hydrated } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import type { AppId } from "@executor-js/sdk";
import { Data } from "effect";
import { Atom } from "effect/reactivity";
import { DashboardClient } from "./api.ts";

class RunKey extends Data.Class<{ readonly app: AppId; readonly run: string }> {}
class TraceKey extends Data.Class<{ readonly app: AppId; readonly trace: string }> {}

const runKeys = (app: AppId) => ({ runs: [app] });

export const runsAtom = Atom.family((app: AppId) =>
  DashboardClient.query("appRuns", "list", {
    ...hydrated({ params: { app }, query: {} }),
    reactivityKeys: runKeys(app),
  }).pipe(settles),
);

const runFamily = Atom.family((key: RunKey) =>
  DashboardClient.query("appRuns", "get", {
    params: { app: key.app, run: key.run },
    reactivityKeys: runKeys(key.app),
  }).pipe(settles),
);
export const runAtom = (app: AppId, run: string) => runFamily(new RunKey({ app, run }));

export const cancelRunAtom = DashboardClient.mutation("appRuns", "cancel");
export const rerunRunAtom = DashboardClient.mutation("appRuns", "rerun");
export const runControlKeys = runKeys;

export const callsAtom = Atom.family((app: AppId) =>
  DashboardClient.query("appRecords", "calls", hydrated({ params: { app }, query: {} })).pipe(
    settles,
  ),
);

const traceFamily = Atom.family((key: TraceKey) =>
  DashboardClient.query("appRecords", "trace", {
    params: { app: key.app, trace: key.trace },
    query: {},
  }).pipe(settles),
);
export const traceAtom = (app: AppId, trace: string) => traceFamily(new TraceKey({ app, trace }));

const pageKeys = (app: AppId) => ({ appPages: [app] });

export const appAccountsAtom = Atom.family((app: AppId) =>
  DashboardClient.query("appPages", "accounts", {
    ...hydrated({ params: { app } }),
    reactivityKeys: pageKeys(app),
  }).pipe(settles),
);
export const appSettingsAtom = Atom.family((app: AppId) =>
  DashboardClient.query("appPages", "settings", {
    ...hydrated({ params: { app } }),
    reactivityKeys: pageKeys(app),
  }).pipe(settles),
);
export const connectAccountAtom = DashboardClient.mutation("appPages", "connect");
export const linkAccountAtom = DashboardClient.mutation("appPages", "link");
export const unlinkAccountAtom = DashboardClient.mutation("appPages", "unlink");
export const checkAccountAtom = DashboardClient.mutation("appPages", "checkAccount");
export const retryHookAtom = DashboardClient.mutation("appPages", "retryHook");
export const setSettingAtom = DashboardClient.mutation("appPages", "setSetting");
export const checkSettingAtom = DashboardClient.mutation("appPages", "checkSetting");
export const appPageKeys = pageKeys;
