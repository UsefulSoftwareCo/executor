import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect, Schedule } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { cloudPagesSetup } from "../support/app-pages.ts";
import { cloudStageReads, stageOfAddress } from "../support/cloud-stage-reads.ts";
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

const server = {
  path: "index.ts",
  content: `import { Access } from "apps";
import { Effect, FileSystem, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/write", "/count"] });
const write = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = new URL(request.url, "http://app.internal");
  const from = Number(url.searchParams.get("from"));
  const count = Number(url.searchParams.get("count"));
  const files = yield* FileSystem.FileSystem;
  yield* files.makeDirectory("/bulk", { recursive: true });
  for (let at = from; at < from + count; at += 1)
    yield* files.writeFileString(\`/bulk/\${at}.txt\`, String(at));
  return HttpServerResponse.text(\`written \${count}\`);
}).pipe(Effect.orDie);
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/write", write),
  HttpRouter.add("GET", "/count", Effect.succeed(HttpServerResponse.text("served"))),
);
`,
};

const page = { path: "ui/dist/index.html", content: "<!doctype html><title>Removal</title>\n" };

const written = 1_050;
const perCall = 50;
const attemptLine = "could not remove the app's files";

layer(HostedLive, { excludeTestServices: true })("Cloud removal purge", (it) => {
  it.effect(
    scenarios.cloudAppsRemovalPurgeRefusedPartway.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
          const evidence = yield* Evidence;
          const files = yield* manifest;
          const app = yield* deploy(actors.owner, `Removal purge ${randomUUID().slice(0, 8)}`, [
            files,
            server,
            page,
          ]);
          const url = yield* pageUrlOf(app);
          const stage = stageOfAddress(url);
          if (stage === undefined)
            return yield* Effect.die(new Error(`No stage in the app's address ${url}`));
          const reads = yield* cloudStageReads(stage);
          const progress: Array<{ readonly phase: string; readonly at: string }> = [];
          const reached = (phase: string) =>
            Effect.suspend(() => {
              progress.push({ phase, at: new Date().toISOString() });
              return evidence.json("removal-purge-progress.json", progress);
            });
          yield* reached("the app is deployed and its address answers");
          const at = (origin: string, path: string) =>
            driver(`GET ${origin}${path}`, () =>
              fetch(`${origin}${path}`, { redirect: "manual" }).then((response) =>
                response.text().then((text) => ({ status: response.status, text })),
              ),
            );
          const get = (path: string) => at(url, path);
          const madeUpId = "app_00000000-0000-4000-8000-000000000000";
          const address = new URL(url);
          const madeUpSlug = `no-such-app-${randomUUID().slice(0, 8)}`;
          const madeUpOrigin = `${address.protocol}//${[madeUpSlug, ...address.hostname.split(".").slice(1)].join(".")}${address.port === "" ? "" : `:${address.port}`}`;
          const apiAnswer = (id: string) =>
            api
              .request(
                actors.owner,
                "GET",
                `/api/organizations/${actors.organization.id}/apps/${id}`,
              )
              .pipe(
                Effect.map((answer) => ({
                  status: answer.status,
                  body: JSON.stringify(answer.body ?? null).replaceAll(id, "<app>"),
                })),
              );
          const addressAnswer = (origin: string, slug: string) =>
            at(origin, "/count").pipe(
              Effect.map((answer) => ({
                status: answer.status,
                text: answer.text.replaceAll(slug, "<slug>"),
              })),
            );
          for (let from = 0; from < written; from += perCall) {
            const wrote = yield* get(`/write?from=${from}&count=${perCall}`);
            expect(wrote, `the app writes files ${from} to ${from + perCall - 1}`).toEqual({
              status: 200,
              text: `written ${perCall}`,
            });
            yield* reached(`files ${from} to ${from + perCall - 1} written`);
          }
          const prefix = `${app.id}/`;
          const before = yield* reads.objects(prefix);
          expect(
            before.length,
            "the app's files take more than one delete batch of 1,000",
          ).toBeGreaterThanOrEqual(1_000);
          yield* reached(`${before.length} of the app's files listed in the bucket`);
          const neverExisted = {
            api: yield* apiAnswer(madeUpId),
            address: yield* addressAnswer(madeUpOrigin, madeUpSlug),
          };
          const removedAt = Date.now();
          const removed = yield* api.request(
            actors.owner,
            "DELETE",
            `/api/organizations/${actors.organization.id}/apps/${app.id}`,
          );
          const atOnce = {
            api: yield* apiAnswer(app.id),
            address: yield* addressAnswer(url, app.slug),
          };
          yield* reached(
            `removed ${removed.status}, api ${atOnce.api.status}, address ${atOnce.address.status}`,
          );
          const leftAtOnce = (yield* reads.objects(prefix)).length;
          const emptied = yield* reads.objects(prefix).pipe(
            Effect.filterOrFail(
              (keys) => keys.length === 0,
              () => new Error("the app's files are still in the bucket"),
            ),
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 36 }),
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          const emptyAt = Date.now();
          yield* reached(`the app's files emptied: ${emptied}`);
          yield* Effect.sleep("60 seconds");
          const attempts = yield* reads.logs(removedAt - 5_000, Date.now(), attemptLine);
          const forApp = attempts.filter((line) => line.message.includes(app.id));
          const afterEmpty = forApp.filter((line) => line.at > emptyAt);
          const later = {
            api: yield* apiAnswer(app.id),
            address: yield* addressAnswer(url, app.slug),
          };
          yield* evidence.json("removal-purge.json", {
            app: app.id,
            filesBefore: before.length,
            removed: removed.status,
            neverExisted,
            atOnce,
            leftAtOnce,
            emptied,
            emptiedAfterMs: emptyAt - removedAt,
            attempts: forApp,
            later,
          });
          expect(
            removed.status,
            "removing the app answers at once though its purge stopped partway",
          ).toBe(200);
          expect(
            atOnce,
            "at once, the removed app answers on the API and its address exactly as an app that never existed",
          ).toEqual(neverExisted);
          expect(emptied, "the removal's retry empties the app's files").toBe(true);
          expect(
            forApp.map((line) => line.message.includes("attempt 1 ")),
            "exactly one attempt failed: the refused second batch",
          ).toEqual([true]);
          expect(
            afterEmpty.length,
            "no attempt runs after the files are gone: the removal's mark is cleared",
          ).toBe(0);
          expect(later, "and still does once its files are gone").toEqual(neverExisted);
        }),
      ),
    20 * 60_000,
  );
});
