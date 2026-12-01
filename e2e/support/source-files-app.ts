import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";

type File = { readonly path: string; readonly content: string };

const manifest = (name: string): File => ({
  path: "package.json",
  content: JSON.stringify({
    name,
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
});

const readerIndex = `import * as Source from "apps/source"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Read = Tool.make("read", {
  parameters: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({ ok: Schema.Boolean, text: Schema.optionalKey(Schema.String), error: Schema.optionalKey(Schema.String) }),
})
const List = Tool.make("list", { parameters: Schema.Struct({ dir: Schema.String }), success: Schema.Array(Schema.String) })
const Tools = Toolkit.make(Read, List)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({
    read: ({ path }) =>
      Source.read(path).pipe(
        Effect.map((text) => ({ ok: true, text })),
        Effect.catchTag("SourceFileNotFound", (error) => Effect.succeed({ ok: false, error: error._tag })),
      ),
    list: ({ dir }) => Source.list(dir),
  }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "source-reader",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

const plainIndex = `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Ping = Tool.make("ping", { success: Schema.String })
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({ ping: () => Effect.succeed("pong") }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "source-plain",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`;

export const markers = () => {
  const id = randomUUID().slice(0, 8);
  return {
    reader: `reader-marker-${id}`,
    plain: `plain-marker-${id}`,
    secret: `secret-marker-${id}`,
  };
};

export const readerFiles = (
  mark: ReturnType<typeof markers>,
  setup: string,
): ReadonlyArray<File> => [
  { path: "index.ts", content: readerIndex },
  { path: "guides/setup.md", content: `${setup} ${mark.reader}` },
  { path: "guides/notes.txt", content: "notes" },
  { path: ".env", content: `TOKEN=${mark.secret}` },
  { path: "key.pem", content: mark.secret },
  {
    path: "skills/triage/SKILL.md",
    content: "---\nname: triage\ndescription: Triage\n---\nTriage.",
  },
  manifest("source-reader"),
];

export const plainFiles = (mark: ReturnType<typeof markers>): ReadonlyArray<File> => [
  { path: "index.ts", content: plainIndex },
  { path: "guides/plain.md", content: `plain ${mark.plain}` },
  manifest("source-plain"),
];

const Read = Schema.Struct({
  ok: Schema.Boolean,
  text: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});

export const checkReader = (
  tool: <A>(
    step: string,
    name: string,
    input: unknown,
    schema: Schema.Codec<A>,
  ) => Effect.Effect<A, unknown>,
  mark: ReturnType<typeof markers>,
  setup: string,
) =>
  Effect.gen(function* () {
    expect(
      yield* tool(`Read the setup guide (${setup})`, "read", { path: "guides/setup.md" }, Read),
    ).toEqual({
      ok: true,
      text: `${setup} ${mark.reader}`,
    });
    expect(
      yield* tool("List the guides", "list", { dir: "guides" }, Schema.Array(Schema.String)),
    ).toEqual(["notes.txt", "setup.md"]);
    expect(
      yield* tool("List the app's root", "list", { dir: "" }, Schema.Array(Schema.String)),
      "the root lists no secret-named file and no skills folder",
    ).toEqual(["guides/", "package.json"]);
    for (const path of [".env", "key.pem", "skills/triage/SKILL.md", "index.ts", "../etc/passwd"])
      expect(yield* tool(`Read ${path}`, "read", { path }, Read), path).toEqual({
        ok: false,
        error: "SourceFileNotFound",
      });
  });
