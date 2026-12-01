import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { cloudPagesSetup } from "../support/app-pages.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { coldLoads, median, runs, todayDist } from "../support/page-first-load.ts";

layer(HostedLive, { excludeTestServices: true })("Cloud page first load", (it) => {
  it.effect(scenarios.cloudAppsPageFirstLoad.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
        const evidence = yield* Evidence;
        const example = (yield* readAppDirectory("packages/apps-next/example")).flatMap((file) =>
          file.path === "index.ts"
            ? [
                {
                  ...file,
                  content: file.content.replace(
                    'Access.declare({ public: ["/webhooks/ping"] })',
                    'Access.declare({ public: ["/", "/webhooks/ping"] })',
                  ),
                },
              ]
            : file.path === "package.json"
              ? [
                  {
                    ...file,
                    content: JSON.stringify({
                      ...(JSON.parse(file.content) as Record<string, unknown>),
                      devDependencies: undefined,
                    }),
                  },
                ]
              : file.path.startsWith("ui/dist/") ||
                  file.path === "ui/vite.config.ts" ||
                  file.path.endsWith(".test.ts")
                ? []
                : [file],
        );
        const built = yield* deploy(actors.owner, "First load, built by Executor", example);
        const today = yield* deploy(actors.owner, "First load, today's inlined page", [
          ...example,
          ...Object.entries(yield* todayDist).map(([path, content]) => ({ path, content })),
        ]);
        const builtUrl = yield* pageUrlOf(built);
        const todayUrl = yield* pageUrlOf(today);
        const measured = {
          built: yield* coldLoads(`${builtUrl}/`),
          today: yield* coldLoads(`${todayUrl}/`),
        };
        const summary = Object.fromEntries(
          Object.entries(measured).flatMap(([variant, byProfile]) =>
            Object.entries(byProfile).map(([profile, loads]) => [
              `${variant} ${profile}`,
              {
                usableMs: median(loads.map((load) => load.usableMs)),
                requests: loads[0]?.requests,
                assetRequests: loads[0]?.assetRequests,
                transferredKb: Math.round((loads[0]?.transferredBytes ?? 0) / 1024),
                protocols: loads[0]?.protocols,
              },
            ]),
          ),
        );
        yield* evidence.json("page-first-load.json", { summary, measured, builtUrl, todayUrl });
        yield* Effect.log(`[page first load] ${JSON.stringify(summary)}`);
        for (const loads of Object.values(measured.built))
          expect(loads.length, "every cold load of the built page became usable").toBe(runs);
        for (const loads of Object.values(measured.today))
          expect(loads.length, "every cold load of today's page became usable").toBe(runs);
      }),
    ),
  );
});
