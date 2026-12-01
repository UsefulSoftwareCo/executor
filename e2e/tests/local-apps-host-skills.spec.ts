import { expect, layer } from "@effect/vitest";
import { createServer, type ServerResponse } from "node:http";
import { Effect, Fiber, Redacted, Schedule, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { Api, body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target, driver } from "../support/platform.ts";
import { githubSkillsApp, heldSkillApp, skillsCatalogApp } from "../support/skills-catalog-app.ts";
import { githubStandIn } from "../support/skills-app.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const SkillIndex = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      app: Schema.Struct({ slug: Schema.String }),
    }),
  ),
  unavailableApps: Schema.optionalKey(
    Schema.Array(Schema.Struct({ app: Schema.String, name: Schema.String, reason: Schema.String })),
  ),
});
const DeployedVersion = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
});
const HeldDocument = Schema.Struct({
  description: Schema.String,
  content: Schema.String,
  version: Schema.String,
});
const SkillDocument = Schema.Struct({
  content: Schema.String,
  files: Schema.Array(Schema.String),
});

layer(TestLive, { excludeTestServices: true })("Local app host, skill catalogs", (it) => {
  it.effect(scenarios.localAppsHostSkillCatalog.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Skills catalog", files: skillsCatalogApp() },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-skills");
        const tool = <A>(label: string, args: unknown, schema: Schema.Codec<A>) =>
          Effect.gen(function* () {
            const result = yield* client.use(label, (client, signal) =>
              client.callTool(
                { name: "skills", arguments: args as Record<string, unknown> },
                undefined,
                { signal },
              ),
            );
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent);
          });
        const listed = yield* tool("List skills", {}, SkillIndex);
        expect(
          listed.skills
            .filter((skill) => skill.app.slug === app.slug)
            .map((skill) => [skill.name, skill.description])
            .toSorted(),
        ).toEqual([
          ["refunds", "How refunds are made"],
          ["triage", "How tickets are triaged"],
        ]);
        const replaced = yield* tool(
          "Read the replaced skill",
          { app: app.slug, name: "refunds" },
          SkillDocument,
        );
        expect(
          replaced.content,
          "the app's catalog replaces the packaged skills/refunds of the same name",
        ).toContain("Refund a charge within 30 days of it.");
        expect(replaced.content).not.toContain("The packaged refunds skill");
        const read = yield* tool("Read a skill", { app: app.slug, name: "triage" }, SkillDocument);
        expect(read.content).toContain("Triage by severity, then by age.");
        expect(read.files.toSorted()).toEqual(["SKILL.md", "reference.md"]);
        const reference = yield* tool(
          "Read a skill's file",
          { app: app.slug, name: "triage", file: "reference.md" },
          SkillDocument,
        );
        expect(reference.content).toBe("Severity one comes first.");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostSkillCatalogFails.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const github = yield* githubStandIn();
        yield* github.failWith(503);
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "GitHub skills",
            files: githubSkillsApp({ api: github.origin, perMember: false }),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-skills-fail");
        const raw = (label: string, args: unknown) =>
          Effect.tap(
            client.use(label, (client, signal) =>
              client.callTool(
                { name: "skills", arguments: args as Record<string, unknown> },
                undefined,
                { signal },
              ),
            ),
            (result) =>
              evidence.json(
                `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                result.structuredContent ?? result.content,
              ),
          );
        const listed = (label: string) =>
          Effect.flatMap(raw(label, {}), (result) =>
            Schema.decodeUnknownEffect(SkillIndex)(result.structuredContent),
          );
        const failing = yield* listed("List skills while GitHub fails");
        expect(
          failing.skills.filter((skill) => skill.app.slug === app.slug).map((skill) => skill.name),
          "the deployed skill still lists",
        ).toEqual(["house"]);
        const named = (failing.unavailableApps ?? []).filter((entry) => entry.app === app.id);
        expect(named, "the app's failing source is named").toHaveLength(1);
        expect(named[0]?.reason).toContain(
          "The skills this app serves from its own MCP server could not be read",
        );
        const read = yield* raw("Read a skill from the failing source", {
          app: app.slug,
          name: "refunds",
        });
        expect(read.isError).toBe(true);
        expect(JSON.stringify(read.content)).toContain("could not be read");
        expect(JSON.stringify(read.content)).not.toContain("AppSkillNotFound");
        yield* github.failWith(null);
        const recovered = yield* listed("List skills once GitHub answers");
        expect(
          recovered.skills
            .filter((skill) => skill.app.slug === app.slug)
            .map((skill) => skill.name)
            .toSorted(),
        ).toEqual(["house", "refunds", "triage"]);
        expect((recovered.unavailableApps ?? []).filter((entry) => entry.app === app.id)).toEqual(
          [],
        );
      }).pipe(Effect.provide(McpClient.layer), Effect.provide(FetchHttpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostSkillReadAcrossRedeploy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const held: Array<ServerResponse> = [];
        const gateServer = createServer((_request, response) => {
          held.push(response);
        });
        const gatePort = yield* driver(
          "start the gate the first version's file read waits on",
          () =>
            new Promise<number>((resolve, reject) => {
              gateServer.once("error", reject);
              gateServer.listen(0, "127.0.0.1", () => {
                const address = gateServer.address();
                if (address === null || typeof address === "string") reject(new Error("No port"));
                else resolve(address.port);
              });
            }),
        );
        const release = Effect.sync(() => {
          for (const response of held.splice(0)) response.end("open");
        });
        yield* Effect.addFinalizer(() =>
          Effect.andThen(
            release,
            driver(
              "close the gate",
              () => new Promise<void>((resolve) => gateServer.close(() => resolve())),
            ).pipe(Effect.orDie),
          ),
        );
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Held skill ${crypto.randomUUID().slice(0, 8)}`,
            files: heldSkillApp({ label: "one", gate: `http://127.0.0.1:${gatePort}/gate` }),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const first = (yield* body(DeployedVersion, created)).app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${first.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-skill-redeploy");
        const reading = yield* Effect.forkChild(
          client.use("Read a skill's later file", (client, signal) =>
            client.callTool(
              {
                name: "skills",
                arguments: { app: first.slug, name: "pinned", file: "2-later.md" },
              },
              undefined,
              { signal },
            ),
          ),
        );
        yield* Effect.suspend(() =>
          held.length > 0
            ? Effect.void
            : Effect.fail(new Error("the read has not reached the held file yet")),
        ).pipe(Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 600 }));
        const redeploying = yield* Effect.forkChild(
          session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", app: first.id, files: heldSkillApp({ label: "two" }) },
            headers,
          ),
        );
        const ping = client
          .use("Ping the app", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(first.slug)}].ping`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
          )
          .pipe(
            Effect.map((result) => JSON.stringify(result.structuredContent ?? result.content)),
            Effect.timeoutOrElse({ duration: "1500 millis", orElse: () => Effect.succeed("held") }),
          );
        const sawDeploy = yield* ping.pipe(
          Effect.flatMap((answer) =>
            answer.includes("pong one")
              ? Effect.fail(new Error("the redeploy has not started"))
              : Effect.succeed(answer),
          ),
          Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 1200 }),
        );
        yield* Effect.sleep("300 millis");
        yield* release;
        const read = yield* Fiber.join(reading);
        const redeployed = yield* Fiber.join(redeploying);
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        const second = (yield* body(DeployedVersion, redeployed)).app.activeVersion;
        yield* evidence.json("skill-read-across-redeploy.json", {
          sawDeploy,
          versions: { one: first.activeVersion, two: second },
          read: read.structuredContent ?? read.content,
          isError: read.isError ?? false,
        });
        expect(read.isError ?? false, JSON.stringify(read.content)).toBe(false);
        const document = yield* Schema.decodeUnknownEffect(HeldDocument)(read.structuredContent);
        const versionOf = {
          [first.activeVersion]: "one",
          [second]: "two",
        } as Record<string, string>;
        const label = versionOf[document.version];
        expect(label, "the version label is one of the two deployments").toBeDefined();
        expect(
          [document.description, document.content],
          "the description and the file come from the deployment the answer names",
        ).toEqual([`Version ${label}`, `later ${label}`]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
