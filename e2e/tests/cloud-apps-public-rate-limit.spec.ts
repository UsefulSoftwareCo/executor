import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { cloudPagesSetup } from "../support/app-pages.ts";
import { Evidence } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { driver } from "../support/platform.ts";

const example = Effect.map(readAppDirectory("packages/apps-next/example"), (files) =>
  files.map((file) =>
    file.path === "index.ts"
      ? { ...file, content: file.content.replace(/, Tick\)(;?)$/mu, ")$1") }
      : file.path === "package.json"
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

layer(HostedLive, { excludeTestServices: true })("Cloud public path rate limit", (it) => {
  it.effect(scenarios.cloudAppsPublicPathRateLimit.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
        const evidence = yield* Evidence;
        const app = yield* deploy(actors.owner, `Rate limited ${randomUUID().slice(0, 8)}`, [
          ...(yield* example),
          { path: "ui/dist/index.html", content: "<!doctype html><title>Rate limited</title>\n" },
        ]);
        yield* Effect.sleep("5 seconds");
        const url = yield* pageUrlOf(app);
        const write = driver("POST /webhooks/ping", () =>
          fetch(`${url}/webhooks/ping`, {
            method: "POST",
            headers: { "content-type": "text/plain" },
            body: "ping",
            redirect: "manual",
          }).then((response) =>
            response.text().then((text) => ({
              status: response.status,
              retryAfter: response.headers.get("retry-after"),
              text,
            })),
          ),
        );
        const started = yield* Clock.currentTimeMillis;
        const answers = yield* Effect.all(
          Array.from({ length: 75 }, () => write),
          { concurrency: "unbounded" },
        );
        const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
        yield* evidence.json("public-writes.json", { seconds, answers });
        yield* evidence.json("write-limit.json", {
          bucket:
            "AppHost's private field #publicWrites, a memoryPublicRateLimit({ limits: cloudPublicRateLimits }) made when the object instance is constructed and never written to storage",
          lifetime:
            "it lives as long as that instance: when Cloudflare evicts the object or the AppsHost Worker is redeployed, a new instance starts a fresh one, so every address's count restarts at its full sixty; that only lets more through for a minute, and never refuses a write the limit would allow",
          bound:
            "within one instance the map tracks no more than trackedAddresses (10,000) addresses; once full, a new address is refused rather than an old one forgotten",
          address:
            "the cf-connecting-ip header Cloudflare sets at its edge (callerAddressHeader), never x-forwarded-for or x-real-ip",
        });
        const admitted = answers.filter((answer) => answer.status !== 429);
        const refused = answers.filter((answer) => answer.status === 429);
        expect(
          admitted.map((answer) => [answer.status, answer.text]),
          "every write the limit admits reaches the app",
        ).toEqual(admitted.map(() => [200, "received"]));
        expect(
          admitted.length,
          "sixty writes from one address within a minute all reach the app, the sixtieth included",
        ).toBeGreaterThanOrEqual(60);
        expect(
          admitted.length,
          "the write limit is exact: sixty, and the one write a second it refills while the writes run, and no more",
        ).toBeLessThanOrEqual(60 + Math.ceil(seconds));
        expect(
          refused.length,
          "the writes past sixty in that minute are refused",
        ).toBeGreaterThanOrEqual(1);
        for (const answer of refused) {
          expect(Number(answer.retryAfter)).toBeGreaterThanOrEqual(1);
          expect((JSON.parse(answer.text) as { readonly _tag: string })._tag).toBe("RateLimited");
        }
      }),
    ),
  );
});
