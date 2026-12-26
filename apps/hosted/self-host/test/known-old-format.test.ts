import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { rememberedApps, type Policy } from "../testing/remembered-apps.ts";
import declarations from "./known-old-format.verifies.ts";

const ways = ["call", "execute"] as const;
const only = (app: string, entry: Record<string, unknown>) =>
  ({
    kind: "tools",
    approval: "client",
    apps: [{ app, tools: { kind: "all" }, ...entry }],
  }) as unknown as Policy;
const anAccount = (id: string) => ({ kind: "account", id });
const withoutAccounts = { kind: "app" };
const askingTheFormat = (statement: string) => statement.includes("apps_host_per_member");

tests(declarations, {
  "an-account-limited-call-asks-nothing": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        for (const account of [true, false]) {
          const app = yield* host.addApp("notes", { account });
          const targets = [withoutAccounts, anAccount(yield* host.link(app))];
          for (const by of ways) {
            const client = yield* host.newCloudClient(only(app, { targets }));
            for (const time of ["first", "second"]) {
              const asked = yield* host.ask(client, by, "notes.find");
              expect(asked.ran, `${time} ${by}`).toEqual([`${app}.find`]);
              expect(asked.statements.filter(askingTheFormat), `${time} ${by}`).toEqual([]);
            }
          }
          yield* host.clear;
        }
      }),
    { runs: 1, setup: rememberedApps },
  ),
  "a-change-between-calls-is-found": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const app = yield* host.addApp("notes", { account: true });
        const account = yield* host.link(app);
        const client = yield* host.newCloudClient(
          only(app, { targets: [withoutAccounts, anAccount(account)] }),
        );
        const { answer, ran, pins } = yield* host.whileToolsDo(
          { write: host.reformat(app) },
          host.ask(client, "execute", "notes.write", "notes.find"),
        );
        expect(answer).not.toContain("AppNotDeployed");
        expect(ran).toEqual([`${app}.write`, `${app}.find`]);
        expect(pins).toEqual([[account]]);
      }),
    { runs: 1, setup: rememberedApps },
  ),
  "a-change-during-a-call-is-found": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        for (const by of ways) {
          const app = yield* host.addApp("notes");
          const client = yield* host.newCloudClient(only(app, { tools: { kind: "readOnly" } }));
          yield* host.ask(client, by, "notes.find");
          const { answer, ran, statements } = yield* host.reformatAfterItsRead(
            app,
            host.ask(client, by, "notes.find"),
          );
          expect(answer).not.toContain("AppNotDeployed");
          expect(ran).toEqual([`${app}.find`]);
          expect(statements.filter(askingTheFormat)).toHaveLength(1);
          yield* host.clear;
        }
      }),
    { runs: 1, setup: rememberedApps },
  ),
  "a-new-format-app-gets-its-accounts": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        const app = yield* host.addApp("notes", { newFormat: true });
        const account = yield* host.link(app);
        for (const by of ways)
          for (const unread of [false, true]) {
            const client = yield* host.newCloudClient(only(app, { targets: [anAccount(account)] }));
            const { ran, pins } = yield* host.whileAppsFail(
              host.ask(client, by, "notes.find"),
              (_parameters, inCallBatch) => unread && inCallBatch,
            );
            expect(ran, `${by}, version ${unread ? "unread" : "read"}`).toEqual([`${app}.find`]);
            expect(pins).toEqual([[account]]);
          }
      }),
    { runs: 1, setup: rememberedApps },
  ),
});
