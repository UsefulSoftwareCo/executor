import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { saveAndDeploy } from "../support/app-authoring.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ id: Schema.String });
const Listed = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    owner: Schema.String,
    createdAt: Schema.String,
    fileCount: Schema.Number,
  }),
);
const Source = Schema.Struct({
  id: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String })),
});

layer(HostedLive, { excludeTestServices: true })("Cloud kept versions", (it) => {
  it.effect(
    scenarios.cloudAppsVersionsListed.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            evidence = yield* Evidence;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const first = yield* readAppDirectory("packages/apps-next/example");
          const second = [...first, { path: "second.ts", content: "export const second = 2;\n" }];
          const created = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `Versions ${randomUUID().slice(0, 8)}`,
            files: first,
          });
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const app = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
          );
          const redeployed = yield* saveAndDeploy(actors.owner, `${prefix}/apps/${app.id}`, {
            files: second,
          });
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);

          const versions = yield* api.request(
            actors.owner,
            "GET",
            `${prefix}/apps/${app.id}/versions`,
          );
          yield* evidence.json("versions.json", { status: versions.status, body: versions.body });
          expect(versions.status, JSON.stringify(versions.body)).toBe(200);
          const listed = yield* body(Listed, versions);
          expect(listed).toHaveLength(2);
          expect(listed[0]!.fileCount).toBe(listed[1]!.fileCount + 1);
          expect(new Set(listed.map((version) => version.owner)).size).toBe(1);
          expect(Date.parse(listed[0]!.createdAt)).toBeGreaterThanOrEqual(
            Date.parse(listed[1]!.createdAt),
          );

          const earlier = yield* api.request(
            actors.owner,
            "GET",
            `${prefix}/apps/${app.id}/source?version=${encodeURIComponent(listed[1]!.id)}`,
          );
          expect(earlier.status, JSON.stringify(earlier.body)).toBe(200);
          const source = yield* body(Source, earlier);
          yield* evidence.json("earlier-source.json", {
            id: source.id,
            paths: source.files.map((file) => file.path),
          });
          expect(source.id).toBe(listed[1]!.id);
          expect(source.files).toHaveLength(listed[1]!.fileCount);
          expect(source.files.map((file) => file.path)).not.toContain("second.ts");
        }),
      ),
    600_000,
  );
});
