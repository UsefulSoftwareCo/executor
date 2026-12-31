import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./format-mismatch.verifies.ts";

const today = `import { defineApp, object, query, router, string } from "apps";

const hello = query(
  { description: "Greet", input: object({}), output: string() },
  async () => "hello",
);

export default defineApp({}, { tools: router({ hello }) });
`;

const apps2 = `import { McpServer } from "apps";

export const app = McpServer.layer({ name: "greeter", version: "1.0.0" });
`;

const Release = Schema.Struct({ version: Schema.String });
const Refused = Schema.Struct({ message: Schema.String });

const api = Effect.gen(function* () {
  const host = yield* localHost;
  const client = yield* host.http();
  const answer = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (text) => ({ status: response.status, text })),
      ),
      Effect.scoped,
      Effect.orDie,
    );
  const read = <A>(schema: Schema.Codec<A, unknown>, path: string) =>
    answer(HttpClientRequest.get(path)).pipe(
      Effect.flatMap(({ text }) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)),
      Effect.orDie,
    );
  const deploy = (name: string, index: string, dependencies: Readonly<Record<string, string>>) =>
    answer(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
        owner: "local",
        name,
        files: [
          { path: "index.ts", content: index },
          {
            path: "package.json",
            content: JSON.stringify({ name: "app", private: true, type: "module", dependencies }),
          },
        ],
      }),
    );
  const refusal = (name: string, index: string, dependencies: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const { status, text } = yield* deploy(name, index, dependencies);
      expect(status).toBe(422);
      return (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refused))(text).pipe(
        Effect.orDie,
      )).message;
    });
  return { deploy, refusal, release: yield* read(Release, "/api/framework/release") };
});

tests(declarations, {
  "wrong-format-version": () =>
    Effect.gen(function* () {
      const { deploy, refusal, release } = yield* api;
      const older = `"apps": "${release.version}"`;

      const pinnedOld = yield* refusal("Newer code", apps2, { apps: release.version });
      expect(pinnedOld).toContain(`declares apps ${release.version}`);
      expect(pinnedOld).toContain("written for apps 2");
      const named = /set "apps": "(2\.[^"]+)"/u.exec(pinnedOld)?.[1] ?? "";
      expect(named).not.toBe("");

      const undeclared = yield* refusal("No version", apps2, {});
      expect(undeclared).toContain(`"apps": "${named}"`);
      expect(undeclared).not.toContain(older);

      const pinnedNew = yield* refusal("Older code", today, { apps: named });
      expect(pinnedNew).toContain(`declares apps ${named}`);
      expect(pinnedNew).toContain("written for the releases before apps 2");
      expect(pinnedNew).toContain(older);
      expect((yield* deploy("Older code", today, { apps: release.version })).status).toBe(200);

      const mistake = yield* refusal("Mistake", `${today}const = 1;\n`, { apps: release.version });
      expect(mistake).toContain("index.ts:9:7");
      expect(mistake).not.toContain("package.json");
      const noDefault = yield* refusal("No default", "export const app = 1;\n", {
        apps: release.version,
      });
      expect(noDefault).not.toContain("written for apps 2");
    }),
});
