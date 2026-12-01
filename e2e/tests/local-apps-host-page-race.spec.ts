import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });

const atAddress = (origin: string, app: string, path: string) =>
  Effect.callback<{ readonly status: number; readonly text: string }, Error>((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "GET",
        headers: { host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}` },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString(),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end();
  });

layer(TestLive, { excludeTestServices: true })(
  "Local app host, a page kept across redeploys",
  (it) => {
    it.effect(
      scenarios.localAppsHostRedeployKeepsLivePage.title,
      (context) =>
        withCase(
          context,
          Effect.gen(function* () {
            const api = yield* Api,
              target = yield* Target,
              evidence = yield* Evidence;
            const session = yield* api.session();
            const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
            const example = yield* readAppDirectory("packages/apps-next/example");
            const files = (marker: string) => [
              ...example
                .filter((file) => !file.path.startsWith("ui/"))
                .map((file) =>
                  file.path === "index.ts" && "content" in file
                    ? {
                        ...file,
                        content: file.content.replace(
                          'Access.declare({ public: ["/webhooks/ping"] })',
                          'Access.declare({ public: ["/", "/webhooks/ping"] })',
                        ),
                      }
                    : file,
                ),
              {
                path: "ui/dist/index.html",
                content: `<!doctype html><title>${marker}</title><script type="module" src="/assets/${marker}.js"></script>`,
              },
              {
                path: `ui/dist/assets/${marker}.js`,
                content: `export const version = "${marker}";\n`,
              },
            ];
            const deploy = (input: Record<string, unknown>) =>
              session
                .send("POST", "/v1/apps/deploy", { owner: "local", ...input }, headers)
                .pipe(Effect.map((answer) => ({ status: answer.status, body: answer.body })));

            const first = yield* deploy({
              name: `Page race ${crypto.randomUUID().slice(0, 8)}`,
              files: files("v1"),
            });
            expect(first.status, JSON.stringify(first.body)).toBe(200);
            const { app } = yield* body(Deployed, first);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
            );

            const [held, later] = yield* Effect.all(
              [
                deploy({ app: app.id, files: files("v2") }),
                Effect.sleep("3 seconds").pipe(
                  Effect.andThen(deploy({ app: app.id, files: files("v3") })),
                ),
              ],
              { concurrency: 2 },
            );
            const page = yield* atAddress(target.metadata.origin, app.id, "/");
            const live = /<title>(v[0-9])<\/title>/u.exec(page.text)?.[1];
            const asset =
              live === undefined
                ? undefined
                : yield* atAddress(target.metadata.origin, app.id, `/assets/${live}.js`);
            yield* evidence.json("page-race.json", {
              held: { status: held.status },
              later: { status: later.status },
              page: { status: page.status, live },
              asset: asset === undefined ? null : { status: asset.status, text: asset.text },
            });
            expect(held.status, JSON.stringify(held.body)).toBe(200);
            expect(later.status, JSON.stringify(later.body)).toBe(200);
            expect(page.status, "the live version's page is served").toBe(200);
            expect(live, "the page is one of the two redeploys'").toMatch(/^v[23]$/u);
            expect(asset?.status, "and so is its own asset").toBe(200);
            expect(asset?.text).toBe(`export const version = "${live}";\n`);
          }),
        ),
      240_000,
    );
  },
);
