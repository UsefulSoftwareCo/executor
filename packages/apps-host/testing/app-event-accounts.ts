import { Effect } from "effect";
import type { Executor } from "@executor-js/sdk/core";
import { SqlClient } from "effect/sql";
import type { EmittedEvent } from "../../apps-next/src/contract.ts";
import { recordAppEvents } from "../src/node/events-sink.ts";
import { servedAppsHost, servedAppsDatabase } from "./served-apps.ts";

const app = "app_desk";
const description = {
  events: [{ name: "note.added", description: "A note was added.", payload: {}, filters: {} }],
};

export const recordedAccounts = (
  emitted: ReadonlyArray<Pick<EmittedEvent, "member" | "account">>,
) =>
  Effect.gen(function* () {
    yield* servedAppsHost;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
      values (${app}, 'code_desk', 'org_desk', 'Desk', now(), 'desk')`;
    yield* sql`insert into apps_host_deployments
        (id, app, owner, build, description, tools, skills)
      values ('dep_desk', ${app}, 'org_desk', 'build_1', ${JSON.stringify(description)}::jsonb, '[]', '[]')`;
    yield* sql`insert into apps_host_active (app, deployment) values (${app}, 'dep_desk')`;
    const recorded: Array<unknown> = [];
    const executor = {
      events: {
        record: ({ accounts, events, member }: Parameters<Executor["events"]["record"]>[0]) =>
          Effect.sync(() => {
            for (const { id, account } of events) recorded.push({ id, member, accounts, account });
          }),
      },
    };
    const { refused } = yield* recordAppEvents(executor as never, sql, () => Effect.succeed(true))(
      app,
      emitted.map((event, index) => ({
        seq: index + 1,
        build: "build_1",
        name: "note.added",
        id: `note-${index + 1}`,
        occurredAt: 0,
        data: {},
        ...event,
      })),
    );
    return { recorded, refused: refused.map(({ seq }) => seq) };
  }).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));
