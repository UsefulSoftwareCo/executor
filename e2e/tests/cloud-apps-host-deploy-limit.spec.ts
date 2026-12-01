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

const DEPLOYS_PER_HOUR = 60;
const Deployed = Schema.Struct({ id: Schema.String });
const Refused = Schema.Struct({
  _tag: Schema.Literal("DeployLimitReached"),
  retryAfterSeconds: Schema.Number,
});

layer(HostedLive, { excludeTestServices: true })("Cloud deploy limit", (it) => {
  it.effect(
    scenarios.cloudAppsHostDeployLimit.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const prefix = `/api/organizations/${actors.organization.id}`;
          const files = yield* readAppDirectory("packages/apps-next/example");
          const broken = files.map((file) =>
            file.path === "index.ts" ? { path: file.path, content: "export const = ;\n" } : file,
          );
          const created = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `Limited ${suffix}`,
            files,
          });
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const app = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
          );

          const failed: Array<number> = [];
          for (let attempt = 2; attempt <= DEPLOYS_PER_HOUR; attempt += 1) {
            const answer = yield* saveAndDeploy(actors.owner, `${prefix}/apps/${app.id}`, {
              files: broken,
            });
            failed.push(answer.status);
          }
          const refusedAt = Date.now();
          const refused = yield* saveAndDeploy(actors.owner, `${prefix}/apps/${app.id}`, {
            files,
          });

          const other = yield* body(
            Schema.Struct({ id: Schema.String }),
            yield* api.request(actors.owner, "POST", "/api/auth/organization/create", {
              name: `Unlimited ${suffix}`,
              slug: `unlimited-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.owner, "DELETE", `/api/organizations/${other.id}`)),
          );
          const otherPrefix = `/api/organizations/${other.id}`;
          const neighbour = yield* api.request(actors.owner, "POST", `${otherPrefix}/apps/deploy`, {
            name: `Neighbour ${suffix}`,
            files,
          });
          const neighbourAfterMs = Date.now() - refusedAt;
          if (neighbour.status === 200) {
            const deployed = yield* body(Deployed, neighbour);
            yield* Effect.addFinalizer(() =>
              api
                .request(actors.owner, "DELETE", `${otherPrefix}/apps/${deployed.id}`)
                .pipe(Effect.ignore),
            );
          }

          yield* evidence.json("deploy-limit.json", {
            created: created.status,
            failed,
            refused: { status: refused.status, body: refused.body },
            neighbour: { status: neighbour.status, afterMs: neighbourAfterMs },
          });
          expect(new Set(failed), "each failed build is admitted, and counts").toEqual(
            new Set([422]),
          );
          expect(failed).toHaveLength(DEPLOYS_PER_HOUR - 1);
          expect(refused.status, JSON.stringify(refused.body)).toBe(429);
          const refusal = yield* body(Refused, refused);
          expect(refusal.retryAfterSeconds).toBeGreaterThan(3000);
          expect(refusal.retryAfterSeconds).toBeLessThanOrEqual(3600);
          expect(neighbour.status, JSON.stringify(neighbour.body)).toBe(200);
          expect(
            neighbourAfterMs,
            "the other organisation deployed in the same minute",
          ).toBeLessThan(60_000);
        }),
      ),
    1_800_000,
  );
});
