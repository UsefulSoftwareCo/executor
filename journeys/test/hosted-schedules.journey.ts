import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import {
  appSchedule,
  enablePause,
  list,
  needsAccount,
  notDeployed,
} from "../src/journeys/hosted-schedules.ts";
import { hoverDisabled, openAppTab } from "./support/hosted.ts";
import { createNotebook, createSource } from "./support/hosted-apps.ts";
import { shareApp } from "./support/hosted-notebook.ts";

const notebook = (
  hosted: HostedPerson,
  options: { readonly name: string; readonly deploy: boolean; readonly account: boolean },
) =>
  createNotebook(hosted, options).pipe(Effect.map((app) => ({ id: app.id, name: options.name })));

const plain = { name: "Notebook", deploy: true, account: false } as const;

for (const declaration of [list.selfHost, list.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebook(hosted, plain), "Schedules");
      yield* web.act("see heartbeat", (page) =>
        page.getByRole("heading", { level: 3, name: "heartbeat" }).waitFor(),
      );
      const tree = yield* web.checkpoint("listed");
      expect(tree).toContain("Every 5 minutes");
    }),
  );

for (const declaration of [enablePause.selfHost, enablePause.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebook(hosted, plain), "Schedules");
      yield* web.act("enable heartbeat", (page) =>
        page.getByRole("button", { name: "Enable" }).click(),
      );
      yield* web.act("see it enabled", (page) =>
        page.getByRole("button", { name: "Pause" }).waitFor(),
      );
      yield* web.act("reload", (page) => page.reload());
      yield* web.act("see it still enabled", (page) =>
        page
          .getByRole("button", { name: "Pause" })
          .or(page.getByRole("button", { name: "Enable" }))
          .waitFor(),
      );
      const enabled = yield* web.checkpoint("enabled");
      expect(enabled).toContain('button "Pause"');
      yield* web.act("pause heartbeat", (page) =>
        page.getByRole("button", { name: "Pause" }).click(),
      );
      yield* web.act("see it paused", (page) =>
        page.getByRole("button", { name: "Enable" }).waitFor(),
      );
      yield* web.act("reload", (page) => page.reload());
      yield* web.act("see it still paused", (page) =>
        page
          .getByRole("button", { name: "Enable" })
          .or(page.getByRole("button", { name: "Pause" }))
          .waitFor(),
      );
      const paused = yield* web.checkpoint("paused");
      expect(paused).toContain('button "Enable"');
    }),
  );

for (const declaration of [needsAccount.selfHost, needsAccount.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const ledger = { name: "Ledger", deploy: true, account: true } as const;
      yield* openAppTab(web, hosted, yield* notebook(hosted, ledger), "Schedules");
      yield* web.act("see the account request", (page) =>
        page
          .getByRole("heading", { level: 3, name: "Link an account to load schedules" })
          .or(page.getByRole("heading", { level: 3, name: "heartbeat" }))
          .waitFor(),
      );
      const tree = yield* web.checkpoint("link-first");
      expect(tree).not.toContain('button "Enable"');
    }),
  );

for (const declaration of [notDeployed.selfHost, notDeployed.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const draft = { name: "Draft", deploy: false, account: false } as const;
      yield* openAppTab(web, hosted, yield* notebook(hosted, draft), "Schedules");
      yield* web.act("see deploy first", (page) =>
        page.getByRole("heading", { level: 2, name: "No version yet" }).waitFor(),
      );
      const tree = yield* web.checkpoint("deploy-first");
      expect(tree).toContain("Deploy this app to load its schedules.");
      expect(tree).not.toContain("heartbeat");
    }),
  );

const tickerIndex = `import { appInterval, defineApp, mutation, object, router } from "apps";

const tick = mutation({ description: "Count a tick", input: object({}) }, async () => ({ ticked: true }));

export default defineApp({}, { tools: router({ tick }), schedules: { nightly: appInterval({ minutes: 60 }, tick, {}) } });
`;

for (const declaration of [appSchedule.selfHost, appSchedule.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createSource(hosted, {
        name: "Ticker",
        deploy: true,
        files: (version) => ({
          "index.ts": tickerIndex,
          "package.json": JSON.stringify({
            name: "ticker",
            type: "module",
            dependencies: { apps: version },
          }),
        }),
      });
      yield* shareApp(hosted, app.id, { kind: "everyone" });
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openAppTab(web, member, { id: app.id, name: "Ticker" }, "Schedules");
      yield* web.act("see nightly", (page) =>
        page.getByRole("heading", { level: 3, name: "nightly" }).waitFor(),
      );
      yield* hoverDisabled(web, "Enable");
      const seen = yield* web.checkpoint("member");
      expect(seen).toContain("Only people who can edit this app can change its app schedules.");
    }),
  );
