import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Path, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { versionedApp } from "../support/lifecycle-apps.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Listed = Schema.Array(
  Schema.Struct({ id: Schema.String, hostDeployment: Schema.optional(Schema.String) }),
);
const Answered = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});

interface Stored {
  readonly files: ReadonlyArray<string>;
  readonly bytes: number;
}

layer(HostedLive, { excludeTestServices: true })("Self-host build retirement", (it) => {
  it.effect(
    scenarios.selfHostAppsBuildRetirement.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, redeploy, agent } = yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence,
            fs = yield* FileSystem.FileSystem,
            path = yield* Path.Path;
          const store = `${target.directory}/data/apps-host`;
          const measure = (kind: "builds" | "vendor") =>
            Effect.gen(function* () {
              const directory = path.join(store, kind);
              const files = (yield* fs.readDirectory(directory))
                .filter((name) => name.endsWith(".json"))
                .sort();
              let bytes = 0;
              for (const name of files)
                bytes += Number((yield* fs.stat(path.join(directory, name))).size);
              return { files, bytes } satisfies Stored;
            });
          const settled = (step: string, kind: "builds" | "vendor", count: number) =>
            measure(kind).pipe(
              Effect.flatMap((stored) =>
                stored.files.length === count
                  ? Effect.succeed(stored)
                  : Effect.fail(
                      `${step}: ${kind} still holds ${stored.files.length}, not ${count}`,
                    ),
              ),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
            );
          const live = (app: string) =>
            Effect.gen(function* () {
              const listed = yield* body(
                Listed,
                yield* api.request(actors.owner, "GET", `${prefix}/apps`),
              );
              return listed.find((entry) => entry.id === app)?.hostDeployment;
            });
          const owner = yield* agent(actors.owner, "build-retirement");
          const call = (slug: string, tool: string, input: unknown = {}) =>
            owner
              .tool(
                `${tool} on ${slug}`,
                "call",
                { calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input } },
                Answered,
              )
              .pipe(Effect.map((answer) => answer.execution.value.value));

          const notes = yield* deploy(
            actors.owner,
            `Retired notes ${randomUUID().slice(0, 8)}`,
            yield* readAppDirectory("packages/apps-next/example"),
          );
          const versions = yield* deploy(
            actors.owner,
            `Retired versions ${randomUUID().slice(0, 8)}`,
            versionedApp(false),
          );
          const firstVersion = yield* live(versions.id);
          yield* call(versions.slug, "add_item", { text: "kept through every build" });
          const twoApps = {
            builds: yield* settled("two apps, one build each", "builds", 2),
            vendor: yield* settled("the two apps share one vendor set", "vendor", 1),
          };

          yield* redeploy(actors.owner, versions.id, versionedApp(true));
          const secondVersion = yield* live(versions.id);
          const afterRedeploy = yield* settled("the replaced build goes", "builds", 2);

          const back = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/apps/${versions.id}/activate`,
            { version: firstVersion, expectedVersion: secondVersion },
          );
          expect(back.status, JSON.stringify(back.body)).toBe(200);
          const rolledBack = yield* live(versions.id);
          const afterRollback = yield* settled("the rolled-back-from build goes", "builds", 2);
          const itemsAfterRollback = yield* call(versions.slug, "count_items");

          const removed = yield* api.request(actors.owner, "DELETE", `${prefix}/apps/${notes.id}`);
          expect(removed.status, JSON.stringify(removed.body)).toBe(200);
          const afterRemoval = {
            builds: yield* settled("the removed app's build goes", "builds", 1),
            vendor: yield* settled("the vendor set the staying app uses stays", "vendor", 1),
          };
          const itemsAfterRemoval = yield* call(versions.slug, "count_items");

          const lastRemoved = yield* api.request(
            actors.owner,
            "DELETE",
            `${prefix}/apps/${versions.id}`,
          );
          expect(lastRemoved.status, JSON.stringify(lastRemoved.body)).toBe(200);
          const afterLastRemoval = {
            builds: yield* settled("the last app's build goes", "builds", 0),
            vendor: yield* settled("a removal leaves vendor sets for the next deploy", "vendor", 1),
          };

          yield* evidence.json("build-retirement.json", {
            deployments: { firstVersion, secondVersion, rolledBack },
            twoApps,
            afterRedeploy,
            afterRollback,
            afterRemoval,
            afterLastRemoval,
            itemsAfterRollback,
            itemsAfterRemoval,
          });
          expect(rolledBack, "the rollback is a new deployment").not.toBe(secondVersion);
          expect(
            afterRedeploy.files,
            "the replaced build is removed and the new one kept",
          ).not.toEqual(twoApps.builds.files);
          expect(
            afterRollback.files,
            "the rolled-back-to build is kept and the one it replaced removed",
          ).not.toEqual(afterRedeploy.files);
          expect(
            afterRollback.files,
            "the build left is one that was active before the removal: the staying app's",
          ).toEqual(expect.arrayContaining(afterRemoval.builds.files));
          expect(afterRemoval.builds.bytes, "the builds' bytes go down").toBeLessThan(
            twoApps.builds.bytes,
          );
          expect(afterRemoval.vendor, "a vendor set still in use is kept").toEqual(twoApps.vendor);
          expect(afterLastRemoval.builds.bytes, "the builds' bytes go to nothing").toBe(0);
          expect(
            afterLastRemoval.vendor,
            "a removal sweeps builds only, so the shipped vendor set is there for the next deploy",
          ).toEqual(twoApps.vendor);
          expect(itemsAfterRollback, "the rolled-back-to version answers").toBe(1);
          expect(itemsAfterRemoval, "and still answers after the sweep").toBe(1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});
