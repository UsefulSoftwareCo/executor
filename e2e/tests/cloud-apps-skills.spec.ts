import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { githubSkillsApp, skillsCatalogApp } from "../support/skills-catalog-app.ts";
import { githubStandInApp } from "../support/skills-github-stand-in-app.ts";
import { body } from "../support/api.ts";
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
const Facts = Schema.Struct({
  address: Schema.Struct({ url: Schema.String, status: Schema.String }),
});
const Received = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ path: Schema.String, label: Schema.NullOr(Schema.String) })),
);
const SkillDocument = Schema.Struct({
  content: Schema.String,
  files: Schema.Array(Schema.String),
});

layer(HostedLive, { excludeTestServices: true })("Cloud skill catalogs", (it) => {
  it.effect(
    scenarios.cloudAppsSkillCatalog.title,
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
    scenarios.cloudAppsSkillCatalogMembersApart.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const suffix = randomUUID().slice(0, 8);
          const standIn = yield* deploy(
            actors.owner,
            `GitHub stand-in ${suffix}`,
            githubStandInApp({ "token-a": "ada", "token-b": "bea" }),
          );
          const origin = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${standIn.id}/host`),
            );
            if (found.address.status !== "ready")
              return yield* Effect.fail(new Error(`The address is ${found.address.status}`));
            return new URL(found.address.url).origin;
          }).pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 120 }));
          const app = yield* deploy(
            actors.owner,
            `Private skills ${suffix}`,
            githubSkillsApp({ api: origin, perMember: true }),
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
            { app: app.slug, name: "ada-only" },
          );
          expect(crossed.isError).toBe(true);
          expect(JSON.stringify(crossed)).not.toContain("Private to ada.");
          const received = yield* Effect.flatMap(HttpClient.HttpClient, (client) =>
            client.execute(HttpClientRequest.get(`${origin}/received`)),
          ).pipe(
            Effect.flatMap((response) => response.text),
            Effect.flatMap(Schema.decodeUnknownEffect(Received)),
            Effect.provide(FetchHttpClient.layer),
          );
          expect(
            received.filter((entry) => entry.label === "bea" && entry.path.includes("blob-ada")),
            "the member's token never asked for the owner's tree or files",
          ).toEqual([]);
          for (const label of ["ada", "bea"])
            expect(
              received.some(
                (entry) => entry.label === label && entry.path.includes(`blob-${label}`),
              ),
              "both members' tokens name one commit, and each fills its own copy with its own token",
            ).toBe(true);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    20 * 60_000,
  );
});
