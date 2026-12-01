import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Granted, emitterFiles, eventFixtures, secrets } from "../support/events.ts";

const editedEmitter = (edits: readonly (readonly [string, string])[]) =>
  emitterFiles.map((file) => ({
    ...file,
    content: edits.reduce((content, [from, to]) => content.replaceAll(from, to), file.content),
  }));

layer(HostedLive, { excludeTestServices: true })("MCP event changes", (it) => {
  it.effect(
    scenarios.mcpEventChanges.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors;
          const {
            prefix,
            suffix,
            emitter,
            callbackUrl,
            awaitDeliveries,
            events,
            emit,
            rpcAs,
            ok,
            refused,
            createKey,
            name,
          } = yield* eventFixtures;
          const key = yield* createKey(`Event changes ${suffix}`);
          const subscribe = (args: Readonly<Record<string, unknown>>, eventName = name) =>
            rpcAs(key.key, "events/subscribe", {
              name: eventName,
              arguments: args,
              delivery: { mode: "webhook", url: callbackUrl, secret: secrets[0] },
              ttlMs: 60 * 60_000,
            });
          const redeploy = (edits: readonly (readonly [string, string])[]) =>
            Effect.gen(function* () {
              const deployed = yield* api.request(
                actors.owner,
                "POST",
                `${prefix}/apps/${emitter.id}/deploy`,
                { files: editedEmitter(edits) },
              );
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            });

          const narrowed = yield* ok(Granted, yield* subscribe({ repo: "acme/widgets" }));
          const everything = yield* ok(Granted, yield* subscribe({}));

          yield* redeploy([["filters: { repo:", "filters: { repository:"]]);
          expect(yield* refused(yield* subscribe({ repo: "acme/widgets" }))).toMatchObject({
            code: -32014,
            data: { feature: "inputSchema", reason: "schema_changed" },
          });
          expect(yield* refused(yield* subscribe({ repo: "acme/widgets" }))).toMatchObject({
            code: -32014,
          });
          const refreshed = yield* ok(Granted, yield* subscribe({}));
          expect(refreshed.id).toBe(everything.id);

          const opened = yield* emit("acme/widgets", 1);
          const delivered = yield* awaitDeliveries((all) =>
            events(all).some(
              (delivery) => delivery.id === opened && delivery.subscription === everything.id,
            ),
          );
          expect(
            events(delivered).filter(
              (delivery) => delivery.id === opened && delivery.subscription === narrowed.id,
            ),
          ).toHaveLength(0);

          yield* redeploy([
            ["filters: { repo:", "filters: { repository:"],
            ['"issue.opened"', '"issue.created"'],
          ]);
          expect(yield* refused(yield* subscribe({}))).toMatchObject({
            code: -32011,
            data: { kind: "event" },
          });
          expect(
            yield* refused(yield* subscribe({ repository: "acme/widgets" }, name)),
          ).toMatchObject({ code: -32011 });
          yield* ok(
            Granted,
            yield* subscribe({ repository: "acme/widgets" }, `${emitter.slug}.issue.created`),
          );
        }),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.mcpEventExpiresAfterRetention.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const {
            suffix,
            callbackUrl,
            awaitDeliveries,
            deliveries,
            emit,
            rpcAs,
            ok,
            createKey,
            name,
            callReceiver,
          } = yield* eventFixtures;
          const key = yield* createKey(`Event retention ${suffix}`);
          const subscription = yield* ok(
            Granted,
            yield* rpcAs(key.key, "events/subscribe", {
              name,
              arguments: {},
              delivery: { mode: "webhook", url: callbackUrl, secret: secrets[0] },
              ttlMs: 60 * 60_000,
            }),
          );
          const answered = yield* callReceiver("respond", "mutation", {
            statuses: { list: "503,503,503,503" },
          });
          expect(answered.status, JSON.stringify(answered.body)).toBe(200);
          const opened = yield* emit("acme/widgets", 7);
          const ofEvent = (
            all: ReadonlyArray<{
              readonly kind: string;
              readonly body: string;
              readonly status: number;
              readonly subscription?: string;
            }>,
          ) =>
            all.filter(
              (delivery) =>
                delivery.kind === "event" &&
                delivery.body.includes(opened) &&
                delivery.subscription === subscription.id,
            );
          yield* awaitDeliveries((all) => ofEvent(all).length >= 1);
          yield* Effect.sleep("110 seconds");
          const all = ofEvent(yield* deliveries);
          expect(
            all.map((delivery) => delivery.status),
            "a today's app's event still pending when it is older than events are kept is dropped as before: its later retries are refused and nothing is delivered after",
          ).not.toContain(200);
          expect(all.length).toBeGreaterThan(0);
        }),
      ),
    { timeout: 300_000 },
  );
});
