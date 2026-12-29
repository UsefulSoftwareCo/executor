import { AppSchedules, DashboardProvider } from "./schedules-server.ts";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { App, AppSchedule, ScheduleSettings } from "@executor-js/sdk";
import type { AppLinkProps } from "@executor-js/ui/contracts/dashboard";
import type { CatalogIcons } from "@executor-js/ui/contracts/icons";
import type { ScheduleBindings } from "@executor-js/ui/contracts/schedules";
import { Effect, Schema } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import declarations from "./schedules-ui.verifies.ts";

const app = Schema.decodeUnknownSync(App)({
  id: "app_notebook",
  slug: "notebook",
  code: "code_notebook",
  owner: "org_lab",
  repository: null,
  activeVersion: "dpl_notebook",
  copiedFrom: null,
  name: "Notebook",
  requirements: { accounts: {} },
  createdAt: new Date(0),
});
const timing = { kind: "interval", milliseconds: 300_000 } as const;
const actor = "user_member";
const saved = (approvalMode: ScheduleSettings["approvalMode"]) =>
  Schema.decodeUnknownSync(ScheduleSettings)({
    id: "sch_heartbeat",
    app: app.id,
    owner: app.owner,
    name: "heartbeat",
    actor,
    enabled: false,
    approvalMode,
    timing,
    nextAt: null,
    activeRun: null,
    revision: "1",
  });
const declared = Schema.decodeUnknownSync(AppSchedule)({
  name: "heartbeat",
  timing,
  input: {},
  app: app.id,
  tool: "beat",
  settings: null,
});

type Controls = NonNullable<ScheduleBindings<never>["controls"]>;
type Change = Pick<ScheduleSettings, "enabled" | "approvalMode">;
const controls = (copy: ScheduleSettings): Controls => {
  const save = Atom.fn<Change>()(() => Effect.succeed(copy));
  const act = Atom.fn<void>()(() => Effect.succeed(copy));
  return {
    declaration: () => ({ configure: save }),
    copy: () => ({ update: save, runNow: act, remove: act }),
  };
};

const serverBox = (settings: ReadonlyArray<ScheduleSettings>, canUse: boolean) => {
  const bindings: ScheduleBindings<never> = {
    settings: Atom.make(AsyncResult.success(settings)),
    definitions: Atom.make(AsyncResult.success([declared])),
    ...(canUse ? { controls: controls(saved("automatic")) } : {}),
  };
  const page = {
    catalogIcons: Atom.make<CatalogIcons>({
      settled: true,
      byPackage: new Map(),
      byName: new Map(),
    }),
    AppLink: ({ children, className }: AppLinkProps) => createElement("a", { className }, children),
    AccountLink: () => null,
    children: createElement(AppSchedules<never>, {
      app,
      canEdit: true,
      actor,
      bindings,
      Failure: () => null,
    }),
  };
  const html = renderToString(createElement(DashboardProvider, page));
  return new JSDOM(html).window.document.querySelector(
    '[role="combobox"][aria-label="Approvals for heartbeat"]',
  )?.textContent;
};

tests(declarations, {
  "server-names-the-approval-mode": property(
    {},
    () =>
      Effect.sync(() => {
        for (const canUse of [true, false]) {
          expect(serverBox([], canUse)).toBe("Skip approvals");
          expect(serverBox([saved("automatic")], canUse)).toBe("Skip approvals");
          expect(serverBox([saved("browser")], canUse)).toBe("Browser approvals");
        }
      }),
    { runs: 1 },
  ),
});
