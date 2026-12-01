import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";

export const fileLimit = 2_000_000;

const head = 'export const filler = "';
const tail = '";\n';

export const fillerOf = (bytes: number) => {
  const content = `${head}${"x".repeat(bytes - head.length - tail.length)}${tail}`;
  expect(new TextEncoder().encode(content).length).toBe(bytes);
  return content;
};

export const sourceWith = (bytes: number) => [
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { filler } from "./filler.ts"

const Size = Tool.make("size", { success: Schema.Number })
const Tools = Toolkit.make(Size)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer(Effect.succeed({ size: () => Effect.succeed(filler.length) }))),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "file-limit",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
  { path: "filler.ts", content: fillerOf(bytes) },
  {
    path: "package.json",
    content: JSON.stringify({
      name: "file-limit",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
];

export const Refused = Schema.Struct({
  _tag: Schema.Literal("VersionBuildFailed"),
  reason: Schema.String,
  stage: Schema.String,
  location: Schema.Struct({ file: Schema.String }),
  message: Schema.String,
});

export const refusal = (bytes: number, file = "filler.ts") => ({
  _tag: "VersionBuildFailed" as const,
  reason: "App build failed",
  stage: "source",
  location: { file },
  message: `App build failed at the source stage: ${file} is ${bytes.toLocaleString("en-US")} bytes; a JavaScript or TypeScript file the build compiles can be at most 2,000,000 bytes (2 MB). Split it into smaller modules, or move data it holds into a JSON file, which this limit does not cover.`,
});

export const pageWith = (bytes: number) => [
  {
    path: "index.ts",
    content: `import { Access } from "apps"
import { Effect } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
export const access = Access.declare({ public: ["/"] })
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")))
`,
  },
  {
    path: "ui/index.html",
    content:
      '<!doctype html><html><body><p id="size"></p><script type="module" src="/main.ts"></script></body></html>\n',
  },
  {
    path: "ui/main.ts",
    content: `import { filler } from "./filler.ts"
document.getElementById("size")!.textContent = String(filler.length)
`,
  },
  { path: "ui/filler.ts", content: fillerOf(bytes) },
  ...sourceWith(bytes).filter((file) => file.path === "package.json"),
];

export const appName = (label: string) => `File limit ${label} ${randomUUID().slice(0, 8)}`;

export const checkLimit = (host: {
  readonly deploy: (
    name: string,
    files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
  ) => Effect.Effect<{ readonly status: number; readonly body: unknown }, unknown>;
  readonly listed: Effect.Effect<string, unknown>;
  readonly remove: (deployed: unknown) => Effect.Effect<void, unknown>;
}) =>
  Effect.gen(function* () {
    const overName = appName("over");
    const over = yield* host.deploy(overName, sourceWith(fileLimit + 1));
    expect(over.status, JSON.stringify(over.body)).toBe(422);
    expect(
      yield* Schema.decodeUnknownEffect(Refused)(over.body),
      "a new-format app's own file one byte over the limit is refused with today's answer",
    ).toEqual(refusal(fileLimit + 1));
    expect(yield* host.listed, "a refused deploy leaves no app").not.toContain(overName);

    const pageName = appName("page");
    const page = yield* host.deploy(pageName, pageWith(fileLimit + 1));
    expect(page.status, JSON.stringify(page.body)).toBe(422);
    expect(
      yield* Schema.decodeUnknownEffect(Refused)(page.body),
      "a file only the page imports, one byte over the limit, is refused with the same answer",
    ).toEqual(refusal(fileLimit + 1, "ui/filler.ts"));
    expect(yield* host.listed, "a refused page deploy leaves no app").not.toContain(pageName);

    const unusedName = appName("unused");
    const unused = yield* host.deploy(unusedName, [
      ...sourceWith(fileLimit).filter((file) => file.path !== "package.json"),
      { path: "unused.ts", content: fillerOf(fileLimit + 1) },
      ...sourceWith(fileLimit).filter((file) => file.path === "package.json"),
    ]);
    expect(
      unused.status,
      `a file over the limit that nothing imports deploys, as today: ${JSON.stringify(unused.body)}`,
    ).toBe(200);
    yield* host.remove(unused.body);

    const atName = appName("at");
    const at = yield* host.deploy(atName, sourceWith(fileLimit));
    expect(at.status, "a file of exactly the limit deploys").toBe(200);
    yield* host.remove(at.body);
    return { over: over.body };
  });
