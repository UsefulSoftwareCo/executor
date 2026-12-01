import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { legacyStorage } from "../support/legacy-storage.ts";
import { localAgent } from "../support/local-links.ts";
import { eventApp, eventName, githubDeliveries } from "../support/pull-request-events.ts";
import { appAddress } from "../support/self-host-apps.ts";
import { serverControl } from "../support/server-control.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
});
const Connection = Schema.Struct({ id: Schema.String });
const Stored = Schema.Array(Schema.Struct({ id: Schema.String, rows: Schema.Number }));

layer(TestLive, { excludeTestServices: true })("Local webhook events", (it) => {
  it.effect(
    scenarios.localAppsWebhookEvents.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const { session, target, headers } = yield* localAgent;
          const evidence = yield* Evidence;
          const gh = yield* githubDeliveries;
          const send = (
            method: "GET" | "POST" | "PUT" | "DELETE",
            path: string,
            payload?: unknown,
          ) => session.send(method, path, payload, headers);
          const created = yield* send("POST", "/v1/apps/deploy", {
            owner: "local",
            name: "Pull request events",
            files: yield* eventApp(gh.github),
          });
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
          const set = yield* send(
            "PUT",
            `/dashboard/api/apps-host/apps/${app.id}/settings/GITHUB_API_URL`,
            { value: gh.github },
          );
          expect(set.status, JSON.stringify(set.body)).toBe(200);
          const connection = yield* body(
            Connection,
            yield* send("POST", "/v1/account-connections", {
              owner: "local",
              target: { app: app.id, requirement: "github", scope: "user" },
            }),
          );
          const linked = yield* send("POST", "/v1/account-connections/submit", {
            connection: connection.id,
            owner: "local",
            method: "token",
            label: "GitHub",
            fields: { token: gh.tokens.asha },
          });
          expect(linked.status, JSON.stringify(linked.body)).toBe(200);
          const accounts = Effect.flatMap(
            send("GET", `/dashboard/api/apps-host/apps/${app.id}/accounts`),
            (response) => body(Schema.Unknown, response),
          );
          yield* evidence.json("accounts-after-link.json", yield* accounts);
          const hook = yield* gh
            .registered("asha")
            .pipe(
              Effect.tapError(() =>
                Effect.flatMap(accounts, (read) =>
                  evidence.json("accounts-with-no-hook.json", read),
                ),
              ),
            );

          const port = new URL(target.metadata.origin).port;
          const deliver = (delivery: {
            readonly headers: Readonly<Record<string, string>>;
            readonly body: string;
          }) =>
            Effect.map(
              appAddress(
                target.metadata.origin,
                `${app.id.replace(/^app_/u, "app-")}.localhost:${port}`,
                new URL(hook.config.url).pathname,
                { ...delivery.headers, "content-length": String(Buffer.byteLength(delivery.body)) },
                { method: "POST", body: delivery.body },
              ),
              (answer) => answer.status,
            );
          const kept = yield* gh.opened("asha", hook.id, "Faster search");
          expect(yield* deliver(kept), "GitHub's signed delivery is recorded").toBe(204);
          expect(
            yield* deliver(kept),
            "GitHub delivering the same delivery again is answered as delivered",
          ).toBe(204);
          const failed = yield* gh.opened("asha", hook.id, "[fail] Broken build");
          expect(
            yield* deliver(failed),
            "a delivery whose transaction rolls back is answered 500, for GitHub to retry",
          ).toBe(500);

          const stored = legacyStorage([
            {
              sql: `SELECT event_id AS id, count(*)::int AS rows FROM executor_events
                WHERE app = $1 AND name = $2 GROUP BY event_id ORDER BY event_id`,
              params: [app.id, eventName],
            },
          ]).pipe(
            Effect.tap(() => serverControl("start")),
            Effect.map((results) => results[0] ?? []),
            Effect.flatMap(Schema.decodeUnknownEffect(Stored)),
          );
          let rows = yield* stored;
          for (
            let attempt = 1;
            attempt < 10 && !rows.some((row) => row.id === kept.id);
            attempt++
          ) {
            yield* Effect.sleep("2 seconds");
            rows = yield* stored;
          }
          yield* Effect.sleep("5 seconds");
          rows = yield* stored;
          yield* evidence.json("executor-events.json", { kept: kept.id, failed: failed.id, rows });
          expect(
            rows,
            "the delivery GitHub sent twice reaches the event store once, and the rolled-back one not at all",
          ).toEqual([{ id: kept.id, rows: 1 }]);
        }),
      ),
    { timeout: 300_000 },
  );
});
