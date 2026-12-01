import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { memberMcpUpstream } from "../support/member-mcp-upstream.ts";
import { memberToolsApp, memberToolsManifest } from "../support/member-tools-app.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Stored = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Tuple([
      Schema.Literal("A member's tool list was stored"),
      Schema.Struct({ app: Schema.String, digest: Schema.String, newContents: Schema.Boolean }),
    ]),
  }),
);

layer(HostedLive, { excludeTestServices: true })("Self-host member instructions", (it) => {
  it.effect(
    scenarios.selfHostAppsMemberInstructions.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence,
            target = yield* Target,
            fs = yield* FileSystem.FileSystem;
          const upstream = yield* memberMcpUpstream({ manyTools: 30, serverTitle: "Work Tracker" });
          const app = yield* deploy(
            actors.owner,
            `Member instructions ${randomUUID().slice(0, 8)}`,
            [memberToolsManifest, memberToolsApp(upstream.url)],
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "work", upstream.many.token);
          yield* linkKey(actors.member, app.id, "work", upstream.few.token);
          const told = (who: Effect.Success<ReturnType<typeof agent>>, step: string) =>
            Effect.andThen(
              who.raw(`${step}: list the app's tools first`, "search", {
                namespace: app.slug,
                query: "",
                limit: 50,
              }),
              Effect.map(who.raw(step, "skills", { app: app.slug, name: "tools" }), (result) =>
                JSON.stringify(result.structuredContent ?? result.content),
              ),
            );
          const a = yield* told(
            yield* agent(actors.owner, "linked-many"),
            "A reads the tools skill",
          );
          const b = yield* told(
            yield* agent(actors.member, "linked-few"),
            "B reads the tools skill",
          );
          const c = yield* told(yield* agent(actors.admin, "unlinked"), "C reads the tools skill");
          const stored = (yield* fs.readFileString(`${target.directory}/server.log`))
            .split("\n")
            .flatMap((line) => {
              const decoded = Schema.decodeUnknownOption(Stored)(line);
              return decoded._tag === "Some" && decoded.value.message[1].app === app.id
                ? [decoded.value.message[1]]
                : [];
            });
          yield* evidence.json("member-instructions.json", { a, b, c, stored });

          expect(a, "A's remote's section, under its prefix and title").toContain(
            "## work: Work Tracker\\n\\nTools for the many member.",
          );
          expect(a, "nothing of B's remote").not.toContain("Tools for the few member.");
          expect(b, "B's remote's section, under its prefix and title").toContain(
            "## work: Work Tracker\\n\\nTools for the few member.",
          );
          expect(b, "nothing of A's remote").not.toContain("Tools for the many member.");
          expect(c, "C linked nothing: no remote's section").not.toContain("## work");
          expect(c).not.toContain("Tools for the");
          expect(
            c,
            "the app declares no instructions of its own, so C has no tools skill",
          ).toContain("AppSkillNotFound");
          const written = stored.filter((row) => row.newContents).map((row) => row.digest);
          expect(written.length, "A's and B's lists were each stored").toBeGreaterThanOrEqual(2);
          expect(new Set(written).size, "each stored list has its own digest").toBe(written.length);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
