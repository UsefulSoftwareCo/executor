import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const staleApp = (counter: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "stale-claim",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Cron, Effect, Layer } from "effect"
import { ClusterCron } from "effect/cluster"

const Key = Provider.apiKey({ name: "Stale claim key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const call = (path: string) => Effect.promise(() => fetch(${JSON.stringify(counter)} + path)).pipe(Effect.asVoid, Effect.ignore)

export const hooks = Accounts.hooks(accounts, {
  onUnlink: (event) => call("/unlink?who=" + encodeURIComponent(event.account.userId ?? "app"))
})

const Tick = ClusterCron.make({
  name: "tick",
  cron: Cron.parseUnsafe("*/2 * * * * *", "UTC"),
  execute: call("/tick")
})

export const app = Layer.mergeAll(Tick)
`,
  },
];

interface Calls {
  readonly ticks: Array<number>;
  readonly unlinks: Array<{ readonly who: string; readonly at: number }>;
}

const counterServer = Effect.acquireRelease(
  Effect.callback<{ readonly url: string; readonly calls: Calls; readonly close: () => void }>(
    (resume) => {
      const calls: Calls = { ticks: [], unlinks: [] };
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://counter.internal");
        if (url.pathname === "/tick") calls.ticks.push(Date.now());
        if (url.pathname === "/unlink")
          calls.unlinks.push({ who: url.searchParams.get("who") ?? "", at: Date.now() });
        response.writeHead(204).end();
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address === null || typeof address === "string")
          return resume(Effect.die(new Error("The counter has no port")));
        resume(
          Effect.succeed({
            url: `http://127.0.0.1:${address.port}`,
            calls,
            close: () => server.close(),
          }),
        );
      });
    },
  ),
  (counter) => Effect.sync(counter.close),
);

const atAddress = (origin: string, host: string, path: string) =>
  Effect.callback<{ readonly status: number }>((resume) => {
    const server = new URL(origin);
    const sent = httpRequest(
      { host: server.hostname, port: server.port, path, method: "GET", headers: { host } },
      (response) => {
        response.resume();
        response.on("end", () => resume(Effect.succeed({ status: response.statusCode ?? 0 })));
      },
    );
    sent.on("error", (error) => resume(Effect.die(error)));
    sent.end();
  });

const ticksAfter = (calls: Calls, at: number) => calls.ticks.filter((tick) => tick > at).length;

const waitForTicks = (calls: Calls, since: number, count: number) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (ticksAfter(calls, since) >= count) return;
      yield* Effect.sleep("1 second");
    }
    return yield* Effect.die(new Error(`The app's job did not run ${count} times within 60 s`));
  });

layer(HostedLive, { excludeTestServices: true })("Self-host removal of a stale claim", (it) => {
  it.effect(
    scenarios.selfHostAppsRemoveStaleClaim.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const target = yield* Target;
          const evidence = yield* Evidence;
          const counter = yield* counterServer;
          const app = yield* deploy(
            actors.owner,
            `Stale claim ${randomUUID().slice(0, 8)}`,
            staleApp(counter.url),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.member, app.id, "key", `stale-${app.slug}`);
          const linked = Date.now();
          yield* waitForTicks(counter.calls, linked, 2);

          const today = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/apps/${app.id}/deploy`,
            {
              files: [
                {
                  path: "index.ts",
                  content: `import { defineApp, router } from "apps";\nexport default defineApp({}, async () => ({ tools: router({}) }));\n`,
                },
                appsManifest,
              ],
            },
          );
          expect(today.status, JSON.stringify(today.body)).toBe(200);
          const versioned = yield* body(
            Schema.Struct({ activeVersion: Schema.NullOr(Schema.String) }),
            yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}`),
          );
          expect(versioned.activeVersion, "the app now has a version in today's format").not.toBe(
            null,
          );
          const claimed = Date.now();
          yield* waitForTicks(counter.calls, claimed, 2);

          const removed = yield* api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`);
          expect(removed.status, JSON.stringify(removed.body)).toBe(200);
          const answered = Date.now();
          yield* Effect.sleep("8 seconds");
          const grace = 1_000;
          const lateTicks = ticksAfter(counter.calls, answered + grace);
          const port = new URL(target.metadata.origin).port;
          const address = yield* atAddress(
            target.metadata.origin,
            `${app.slug}.${actors.organization.slug}.localhost:${port}`,
            "/",
          );
          const nobody = yield* atAddress(
            target.metadata.origin,
            `nothing-${randomUUID().slice(0, 8)}.${actors.organization.slug}.localhost:${port}`,
            "/",
          );
          const member = yield* body(
            Schema.Struct({ user: Schema.Struct({ id: Schema.String }) }),
            yield* api.request(actors.member, "GET", "/api/auth/get-session"),
          );
          yield* evidence.json("stale-claim-removal.json", {
            ticks: counter.calls.ticks.map((tick) => tick - linked),
            unlinks: counter.calls.unlinks.map((unlink) => ({
              who: unlink.who,
              msBeforeAnswer: answered - unlink.at,
            })),
            removeAnsweredMs: answered - linked,
            lateTicks,
            address: address.status,
            addressNamingNoApp: nobody.status,
          });
          expect(lateTicks, "nothing is left loaded or waking after the removal").toBe(0);
          expect(
            counter.calls.unlinks.map((unlink) => unlink.who),
            "the linked account's unlink hook rang once",
          ).toEqual([member.user.id]);
          for (const unlink of counter.calls.unlinks)
            expect(unlink.at, "the hook rang before the removal answered").toBeLessThanOrEqual(
              answered,
            );
          expect(
            address.status,
            "the removed app's address answers as an address that names no app",
          ).toBe(nobody.status);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    180_000,
  );
});
