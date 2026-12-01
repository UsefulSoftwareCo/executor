import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Evidence } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { appAddress, selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const example = Effect.map(readAppDirectory("packages/apps-next/example"), (files) =>
  files.map((file) =>
    file.path === "package.json"
      ? {
          ...file,
          content: JSON.stringify({
            ...(JSON.parse(file.content) as Record<string, unknown>),
            devDependencies: undefined,
          }),
        }
      : file,
  ),
);

layer(HostedLive, { excludeTestServices: true })("Self-host public path rate limit", (it) => {
  it.effect(scenarios.selfHostAppsPublicPathRateLimit.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const port = new URL(target.metadata.origin).port;
        const app = yield* deploy(actors.owner, `Rate limited ${randomUUID().slice(0, 8)}`, [
          ...(yield* example),
          { path: "ui/dist/index.html", content: "<!doctype html><title>Rate limited</title>\n" },
        ]);
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const ping = appAddress(
          target.metadata.origin,
          host,
          "/webhooks/ping",
          { "content-type": "text/plain" },
          { method: "POST", body: "ping" },
        );
        const write = ping;
        const started = yield* Clock.currentTimeMillis;
        const answers: Array<Effect.Success<typeof write>> = [];
        while (answers.length < 40 && answers.at(-1)?.status !== 429) answers.push(yield* write);
        const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
        yield* evidence.json("public-writes.json", {
          seconds,
          answers: answers.map((answer) => ({
            status: answer.status,
            retryAfter: answer.headers["retry-after"] ?? null,
            text: answer.text,
          })),
        });
        const admitted = answers.slice(0, -1);
        const limited = answers.at(-1)!;
        expect(
          limited.status,
          "a write from the same address is refused once the limit is passed",
        ).toBe(429);
        expect(
          admitted.map((answer) => [answer.status, answer.text]),
          "every write before it reached the app",
        ).toEqual(admitted.map(() => [200, "received"]));
        expect(
          admitted.length,
          "at least the ten writes a minute allows reach the app",
        ).toBeGreaterThanOrEqual(10);
        expect(
          admitted.length,
          "no more than ten, plus the one the limit refills every six seconds the writes took",
        ).toBeLessThanOrEqual(10 + Math.floor(seconds / 6));
        expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
        const refused = JSON.parse(limited.text) as {
          readonly _tag: string;
          readonly retryAfterSeconds: number;
        };
        expect(refused._tag).toBe("RateLimited");
        expect(refused.retryAfterSeconds).toBe(Number(limited.headers["retry-after"]));
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
