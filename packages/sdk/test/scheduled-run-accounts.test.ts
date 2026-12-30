import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import type { AppAccounts } from "../src/contracts/apps.ts";
import type { AccountLinkRecord, ResourceLifecycle } from "../src/contracts/executor.ts";
import { ScheduleId } from "../src/contracts/schedules.ts";
import { OwnerId, ToolName } from "../src/contracts/shared.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSchedules } from "../src/implementation/schedules.ts";
import {
  accountOf,
  backgroundApp,
  backgroundCrypto,
  providers,
  sharedBackgroundApps,
  versionOf,
} from "../testing/background-apps.ts";
import declarations from "./scheduled-run-accounts.verifies.ts";

const hour = 3_600_000;
const owner = OwnerId.make("owner_acme");
const schedule = ScheduleId.make("sch_one");
const timing = { kind: "interval", milliseconds: hour } as const;
const Run = {
  scope: Schema.Literals(["app", "user"]),
  change: Schema.Literals(["none", "replaced", "removed"]),
};
const every = Object.fromEntries(
  Run.scope.literals.flatMap((scope) =>
    Run.change.literals.map((change) => [`${scope}, ${change}`, { scope, change }]),
  ),
);
const unused = (): never => {
  throw new Error("This schedule neither pauses for approval nor reads credentials.");
};

tests(declarations, {
  "accounts-chosen-again-after-the-claim": property(
    Run,
    ({ scope, change }, { setup: { storage, db } }) =>
      Effect.gen(function* () {
        yield* db.deleteMany("scheduledRuns", {});
        yield* db.deleteMany("schedules", {});
        yield* db.updateMany("apps", {
          where: (b) => b("id", "=", backgroundApp),
          set: { activeDeployment: versionOf(backgroundApp, "inactive") },
        });
        yield* db.create("schedules", {
          id: schedule,
          app: backgroundApp,
          owner,
          name: "daily",
          actor: scope === "app" ? null : "actor",
          timing,
          enabled: true,
          approvalMode: "automatic",
          nextAt: new Date(yield* Clock.currentTimeMillis),
          activeRun: null,
          revision: "saved",
        });

        const slot = scope === "app" ? "team" : "own";
        const link = (requirement: string, name: string): AccountLinkRecord => ({
          requirement,
          account: accountOf(name),
          provider: providers.current,
        });
        let linked: ReadonlyArray<string> = ["first"];
        const events: Array<string> = [];
        const selected = (requirement: string) =>
          Effect.gen(function* () {
            if (requirement !== slot) return [link(requirement, "always")];
            const claimed = yield* db.findFirst("scheduledRuns", {
              where: (b) => b("status", "=", "running"),
            });
            events.push(
              `chose ${linked.join() || "nothing"} ${claimed === null ? "before" : "after"} claiming`,
            );
            return linked.map((name) => link(slot, name));
          }).pipe(Effect.orDie);
        const used = (what: string, accounts: AppAccounts) => {
          const ids = scope === "app" ? accounts.app["team"] : accounts.user?.["own"];
          events.push(`${what} ${ids?.map((id) => id.slice("acc_".length)).join()}`);
        };
        const { dispatcher } = makeSchedules(
          storage,
          { get: unused },
          {
            accountNeedingReconnect: () => Effect.succeed(undefined),
            scheduled: ({ accounts }: { readonly accounts: AppAccounts }) =>
              Effect.sync(() => {
                used("listed with", accounts);
                return {
                  version: versionOf(backgroundApp, "inactive"),
                  items: [{ name: "daily", scope, timing, tool: ToolName.make("sync"), input: {} }],
                };
              }),
            call: ({ accounts }: { readonly accounts: AppAccounts }) =>
              Effect.sync(() => {
                used("called with", accounts);
                return { status: "completed", toolError: false };
              }),
            resume: unused,
          } as unknown as Parameters<typeof makeSchedules>[2],
          { encrypt: unused, decrypt: unused } as unknown as Parameters<typeof makeSchedules>[3],
          yield* hostCrypto,
          {
            appLinks: () => selected("team"),
            userLinks: () => selected("own"),
          } as unknown as ResourceLifecycle,
        );
        yield* dispatcher.run({
          runner: "runner",
          work: { schedule },
          authorize: ({ phase }) =>
            Effect.sync(() => {
              events.push(`authorized ${phase}`);
              if (change === "replaced") linked = ["second"];
              if (change === "removed") linked = [];
            }),
        });

        const after = change === "none" ? "first" : "second";
        expect(events).toEqual([
          "chose first before claiming",
          "authorized start",
          ...(change === "removed"
            ? ["chose nothing after claiming"]
            : [`chose ${after} after claiming`, `listed with ${after}`, `called with ${after}`]),
        ]);
        const runs = yield* db.findMany("scheduledRuns", {});
        expect(runs.map(({ status, failure }) => ({ status, failure }))).toEqual([
          change === "removed"
            ? { status: "failed", failure: "AccountRequired" }
            : { status: "succeeded", failure: null },
        ]);
      }).pipe(Effect.provide(backgroundCrypto)),
    { runs: 1, setup: sharedBackgroundApps(owner), regressions: every },
  ),
});
