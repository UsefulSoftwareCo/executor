import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { FetchHttpClient, HttpClient } from "effect/http";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { appsManifest } from "../support/apps-release.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { probeMcp } from "../support/mcp-apps-client.ts";

const Refusal = Schema.Struct({ error: Schema.String, message: Schema.String });

const varying = new Set(["date", "traceparent", "tracestate", "x-trace-id", "server-timing"]);

const shape = (
  answer: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly text: string;
  },
  slug: string,
) => ({
  status: answer.status,
  headers: Object.fromEntries(
    Object.entries(answer.headers)
      .filter(([name]) => !varying.has(name.toLowerCase()))
      .map(([name, value]) => [
        name.toLowerCase(),
        name.toLowerCase() === "content-length" ? "" : value,
      ])
      .toSorted((left, right) => (String(left[0]) < String(right[0]) ? -1 : 1)),
  ),
  body: answer.text.split(slug).join("<slug>"),
});

layer(HostedLive, { excludeTestServices: true })(
  "Self-host pass-through addresses for callers who cannot see the app",
  (it) => {
    it.effect(scenarios.selfHostAppsPassThroughUnseen.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent, setAudience, groupOf } =
            yield* selfHostAppsHostSetup;
          const origin = (yield* Target).metadata.origin;
          const evidence = yield* Evidence;
          const manager = actors.owner,
            member = actors.member,
            outsider = actors.admin;

          const files = (yield* readAppDirectory(
            "packages/apps-next/test-apps/mcp-apps-inbox",
          )).filter((file) => !file.path.startsWith("test/"));
          const next = yield* deploy(manager, `Unseen ${randomUUID().slice(0, 8)}`, files);
          const today = yield* api.request(manager, "POST", `${prefix}/apps/deploy`, {
            name: `Unseen today ${randomUUID().slice(0, 8)}`,
            files: [
              {
                path: "index.ts",
                content: `import { defineApp, router } from "apps";\nexport default defineApp({}, async () => ({ tools: router({}) }));\n`,
              },
              appsManifest,
            ],
          });
          expect(today.status, JSON.stringify(today.body)).toBe(200);
          const todays = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
          )(today.body);
          yield* Effect.addFinalizer(() =>
            api.request(manager, "DELETE", `${prefix}/apps/${todays.id}`).pipe(Effect.ignore),
          );
          const group = yield* groupOf(member, `Unseen users ${next.slug}`);
          yield* setAudience(next.id, { kind: "groups", groups: [group] });
          yield* setAudience(todays.id as typeof next.id, { kind: "groups", groups: [group] });

          const withKey = (key: Redacted.Redacted<string>) => ({
            authorization: `Bearer ${Redacted.value(key)}`,
            "x-executor-organization": actors.organization.id,
          });
          const outsiderKey = withKey((yield* agent(outsider, "outsider")).key.key);
          const memberKey = withKey((yield* agent(member, "member")).key.key);
          const unknownSlug = `nothing-${randomUUID().slice(0, 8)}`;

          const unknown = yield* probeMcp(`${origin}/mcp/apps/${unknownSlug}`, outsiderKey);
          const unseenNext = yield* probeMcp(`${origin}/mcp/apps/${next.slug}`, outsiderKey);
          const unseenToday = yield* probeMcp(`${origin}/mcp/apps/${todays.slug}`, outsiderKey);
          const seenToday = yield* probeMcp(`${origin}/mcp/apps/${todays.slug}`, memberKey);
          const answers = {
            unknown: shape(unknown, unknownSlug),
            unseenNewFormat: shape(unseenNext, next.slug),
            unseenToday: shape(unseenToday, todays.slug),
            seenToday: shape(seenToday, todays.slug),
          };
          yield* evidence.json("pass-through-unseen.json", answers);
          expect(answers.unknown.status).toBe(404);
          expect(
            (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(unknown.text)).error,
          ).toBe("AppNotFound");
          expect(answers.unseenNewFormat).toEqual(answers.unknown);
          expect(answers.unseenToday).toEqual(answers.unknown);
          expect(seenToday.status).toBe(409);
          expect(
            (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(seenToday.text))
              .error,
          ).toBe("NotNewFormat");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    );

    it.effect(scenarios.selfHostAppsPassThroughMetadataUnseen.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy } = yield* selfHostAppsHostSetup;
          const origin = (yield* Target).metadata.origin;
          const evidence = yield* Evidence;
          const files = (yield* readAppDirectory(
            "packages/apps-next/test-apps/mcp-apps-inbox",
          )).filter((file) => !file.path.startsWith("test/"));
          const app = yield* deploy(actors.owner, `Metadata ${randomUUID().slice(0, 8)}`, files);
          const unknownSlug = `nothing-${randomUUID().slice(0, 8)}`;
          const read = (slug: string) =>
            Effect.gen(function* () {
              const client = yield* HttpClient.HttpClient;
              const response = yield* client.get(
                `${origin}/.well-known/oauth-protected-resource/mcp/apps/${slug}`,
              );
              return {
                status: response.status,
                headers: response.headers,
                text: yield* response.text,
              };
            }).pipe(Effect.provide(FetchHttpClient.layer));
          const existing = shape(yield* read(app.slug), app.slug);
          const missing = shape(yield* read(unknownSlug), unknownSlug);
          yield* evidence.json("pass-through-metadata-unseen.json", { existing, missing });
          expect(existing.status).toBe(200);
          expect(existing).toEqual(missing);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    );
  },
);
