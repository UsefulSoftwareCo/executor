import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Refused = Schema.Struct({
  _tag: Schema.Literal("VersionBuildFailed"),
  message: Schema.String,
});

const svg = (label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg"><title>${label}</title></svg>\n`;

layer(TestLive, { excludeTestServices: true })("Local portable page paths", (it) => {
  it.effect(scenarios.localAppsDeployRefusesUnportablePaths.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = (yield* readAppDirectory("packages/apps-next/example")).filter(
          (file) => !file.path.startsWith("ui/"),
        );
        const page = (
          assets: ReadonlyArray<{ readonly path: string; readonly content: string }>,
        ) => [
          ...example,
          { path: "ui/dist/index.html", content: "<!doctype html><title>Portable</title>\n" },
          ...assets,
        ];
        const deploy = (
          name: string,
          files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
        ) => session.send("POST", "/v1/apps/deploy", { owner: "local", name, files }, headers);

        const control = yield* deploy(
          "Portable names",
          page([
            { path: "ui/dist/assets/Logo.svg", content: svg("upper") },
            { path: "ui/dist/assets/logo-small.svg", content: svg("lower") },
          ]),
        );
        expect(control.status, JSON.stringify(control.body)).toBe(200);
        const { app } = yield* body(Deployed, control);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );

        for (const [label, assets, says] of [
          [
            "differ only in case",
            [
              { path: "ui/dist/assets/Logo.svg", content: svg("upper") },
              { path: "ui/dist/assets/logo.svg", content: svg("lower") },
            ],
            "differ only in case or Unicode form",
          ],
          [
            "a name over 255 bytes",
            [{ path: `ui/dist/assets/${"a".repeat(300)}.svg`, content: svg("long") }],
            "longer than 255 bytes",
          ],
          [
            "a character Windows refuses",
            [{ path: "ui/dist/assets/a:b.svg", content: svg("colon") }],
            "a character Windows refuses",
          ],
        ] as const) {
          const name = `Unportable, ${label}`;
          const refused = yield* deploy(name, page(assets));
          yield* evidence.json(`${label.replaceAll(" ", "-")}.json`, {
            status: refused.status,
            body: refused.body,
          });
          expect(refused.status, JSON.stringify(refused.body)).toBe(422);
          expect((yield* body(Refused, refused)).message).toContain(says);
          const listed = yield* session.send("GET", "/v1/apps?owner=local", undefined, headers);
          expect(JSON.stringify(listed.body)).not.toContain(name);
        }
      }),
    ),
  );
});
