import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { cloudPagesSetup } from "../support/app-pages.ts";
import { Evidence } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { driver } from "../support/platform.ts";

const slowSource = (
  declared: string | undefined,
  waits: string,
) => `import { Access, Http } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/slow"] });
${declared === undefined ? "" : `export const http = Http.declare({ firstResponse: ${JSON.stringify(declared)} });\n`}export const app = HttpRouter.add(
  "GET",
  "/slow",
  Effect.sleep(${JSON.stringify(waits)}).pipe(Effect.as(HttpServerResponse.text("finally"))),
);
`;

layer(HostedLive, { excludeTestServices: true })("Cloud first-response limits", (it) => {
  it.effect(
    scenarios.cloudAppsFirstResponseCeiling.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
          const evidence = yield* Evidence;
          const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
            (file) => file.path === "package.json",
          );
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const suffix = randomUUID().slice(0, 8);
          const slow = (label: string, declared: string | undefined, waits: string) =>
            Effect.gen(function* () {
              const app = yield* deploy(actors.owner, `${label} ${suffix}`, [
                manifest,
                { path: "index.ts", content: slowSource(declared, waits) },
                { path: "ui/dist/index.html", content: "<!doctype html><title>Slow</title>\n" },
              ]);
              yield* Effect.sleep("5 seconds");
              const url = yield* pageUrlOf(app);
              const started = Date.now();
              const answer = yield* driver(`GET /slow (${label})`, () =>
                fetch(`${url}/slow`, { redirect: "manual" }).then((response) =>
                  response.text().then((text) => ({ status: response.status, text })),
                ),
              );
              return { ...answer, wallMs: Date.now() - started };
            });
          const [undeclared, declared] = yield* Effect.all(
            [
              slow("Undeclared", undefined, "70 seconds"),
              slow("Declares", "3 minutes", "150 seconds"),
            ],
            { concurrency: 2 },
          );
          yield* evidence.json("first-response.json", { undeclared, declared });
          const defaultSeconds = 60;
          const ceilingSeconds = 600;
          expect(undeclared.status, undeclared.text).toBe(504);
          expect(undeclared.text).toContain(`did not start answering within ${defaultSeconds} s`);
          expect(
            undeclared.text,
            "the ceiling Cloud tells the author is the declared one",
          ).toContain(`up to ${ceilingSeconds} s on this host`);
          expect(declared, "a declared 3 minutes is given on Cloud").toMatchObject({
            status: 200,
            text: "finally",
          });
          expect(declared.wallMs).toBeGreaterThanOrEqual(150_000);
        }),
      ),
    900_000,
  );
});
