import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { githubSkillsApp, skillsCatalogApp } from "../support/skills-catalog-app.ts";
import { githubStandIn } from "../support/skills-app.ts";
import { scenarios } from "../test-plan.ts";

const SkillIndex = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      app: Schema.Struct({ slug: Schema.String }),
    }),
  ),
});
const SkillDocument = Schema.Struct({
  content: Schema.String,
  files: Schema.Array(Schema.String),
});

layer(HostedLive, { excludeTestServices: true })("Self-host skill catalogs", (it) => {
  it.effect(
    scenarios.selfHostAppsSkillCatalog.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience } = yield* selfHostAppsHostSetup;
          const app = yield* deploy(
            actors.owner,
            `Skills catalog ${randomUUID().slice(0, 8)}`,
            skillsCatalogApp(),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const member = yield* agent(actors.member, "member");
          const listed = yield* member.tool("List skills", "skills", {}, SkillIndex);
          expect(
            listed.skills
              .filter((skill) => skill.app.slug === app.slug)
              .map((skill) => [skill.name, skill.description])
              .toSorted(),
          ).toEqual([
            ["refunds", "How refunds are made"],
            ["triage", "How tickets are triaged"],
          ]);
          const read = yield* member.tool(
            "Read a skill",
            "skills",
            { app: app.slug, name: "triage" },
            SkillDocument,
          );
          expect(read.content).toContain("Triage by severity, then by age.");
          expect(read.files.toSorted()).toEqual(["SKILL.md", "reference.md"]);
          const reference = yield* member.tool(
            "Read a skill's file",
            "skills",
            { app: app.slug, name: "triage", file: "reference.md" },
            SkillDocument,
          );
          expect(reference.content).toBe("Severity one comes first.");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.selfHostAppsSkillCatalogMembersApart.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const github = yield* githubStandIn({ tokens: { "token-a": "ada", "token-b": "bea" } });
          const app = yield* deploy(
            actors.owner,
            `Private skills ${randomUUID().slice(0, 8)}`,
            githubSkillsApp({ api: github.origin, perMember: true }),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "github", "token-a");
          yield* linkKey(actors.member, app.id, "github", "token-b");
          const owner = yield* agent(actors.owner, "owner");
          const member = yield* agent(actors.member, "member");
          const names = (who: typeof owner, step: string) =>
            Effect.map(who.tool(step, "skills", {}, SkillIndex), (listed) =>
              listed.skills
                .filter((skill) => skill.app.slug === app.slug)
                .map((skill) => skill.name)
                .toSorted(),
            );
          expect(yield* names(owner, "The owner lists skills")).toEqual([
            "ada-only",
            "house",
            "refunds",
            "triage",
          ]);
          expect(yield* names(member, "The member lists skills")).toEqual([
            "bea-only",
            "house",
            "refunds",
            "triage",
          ]);
          const own = yield* owner.tool(
            "The owner reads their private skill",
            "skills",
            { app: app.slug, name: "ada-only" },
            SkillDocument,
          );
          expect(own.content).toContain("Private to ada.");
          const crossed = yield* member.raw(
            "The member asks for the owner's private skill",
            "skills",
            {
              app: app.slug,
              name: "ada-only",
            },
          );
          expect(crossed.isError).toBe(true);
          expect(JSON.stringify(crossed)).not.toContain("Private to ada.");
          expect(yield* names(owner, "The owner lists skills again")).toContain("ada-only");
          expect(yield* names(member, "The member lists skills again")).not.toContain("ada-only");
          const fetched = yield* github.received;
          for (const token of ["token-a", "token-b"])
            expect(
              fetched.some(
                (entry) =>
                  entry.authorization === `Bearer ${token}` && entry.path.includes("/git/blobs/"),
              ),
              "both members' tokens name one commit, and each fills its own copy with its own token",
            ).toBe(true);
        }).pipe(Effect.provide(McpClient.layer), Effect.provide(FetchHttpClient.layer)),
      ),
    300_000,
  );
});
