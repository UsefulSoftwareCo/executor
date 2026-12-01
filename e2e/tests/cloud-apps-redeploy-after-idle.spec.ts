import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { cloudPagesSetup } from "../support/app-pages.ts";
import { Evidence } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { driver } from "../support/platform.ts";

const manifest = Effect.flatMap(readAppDirectory("packages/apps-next/example"), (files) => {
  const found = files.find((file) => file.path === "package.json");
  return found === undefined
    ? Effect.die(new Error("The example has no package.json"))
    : Effect.succeed({
        ...found,
        content: JSON.stringify({
          ...(JSON.parse(found.content) as Record<string, unknown>),
          devDependencies: undefined,
        }),
      });
});

const version = (routes: ReadonlyArray<string>) => ({
  path: "index.ts",
  content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ${JSON.stringify(publicPaths)} });
export const app = Layer.mergeAll(${routes
    .map(
      (route) =>
        `HttpRouter.add("GET", ${JSON.stringify(route)}, Effect.succeed(HttpServerResponse.text(${JSON.stringify(route)})))`,
    )
    .join(", ")});
`,
});

const publicPaths = ["/first", "/second"];

const page = { path: "ui/dist/index.html", content: "<!doctype html><title>Redeploy</title>\n" };

layer(HostedLive, { excludeTestServices: true })("Cloud redeploy after idle", (it) => {
  it.effect(
    scenarios.cloudAppsRedeployAfterIdle.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
          const evidence = yield* Evidence;
          const files = yield* manifest;
          const app = yield* deploy(
            actors.owner,
            `Redeploy after idle ${randomUUID().slice(0, 8)}`,
            [files, version(["/first"]), page],
          );
          const url = yield* pageUrlOf(app);
          const get = (route: string) =>
            driver(`GET ${route}`, () =>
              fetch(`${url}${route}`, { redirect: "manual" }).then((response) =>
                response.text().then((text) => ({ status: response.status, text })),
              ),
            );
          const first = yield* get("/first");
          expect(first, "the first version answers its route").toEqual({
            status: 200,
            text: "/first",
          });
          yield* Effect.sleep("150 seconds");
          const redeployed = yield* api.request(
            actors.owner,
            "POST",
            `/api/organizations/${actors.organization.id}/apps/${app.id}/deploy`,
            { files: [files, version(["/second"]), page] },
          );
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          const second = yield* get("/second");
          const firstAfter = yield* get("/first");
          yield* evidence.json("redeploy-after-idle.json", { first, second, firstAfter });
          expect(
            second,
            "after the host sat idle, the redeployed version's new route answers: the new build runs, not the earlier one",
          ).toEqual({ status: 200, text: "/second" });
          expect(
            firstAfter.status,
            "and the route only the earlier version had no longer answers",
          ).toBe(404);
        }),
      ),
    10 * 60_000,
  );
});
