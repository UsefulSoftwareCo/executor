import { expect } from "@effect/vitest";
import { property, requireSession, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { mcpCatalog } from "../src/implementation/mcp-catalog.ts";
import { nativeRouter } from "../src/implementation/router.ts";
import declarations from "./mcp-ui-resources.verifies.ts";

const url = "https://mcp.example/mcp";
const page = "ui://fixture/board.html";
const contents = [
  {
    uri: page,
    mimeType: "text/html;profile=mcp-app",
    text: "<p>board</p>",
    _meta: { ui: { prefersBorder: true } },
  },
];

const server = (flat: boolean, reads: Array<unknown>) => async (request: Request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const message = (await request.json()) as {
    readonly id?: number | string;
    readonly method: string;
    readonly params?: {
      readonly uri?: string;
      readonly capabilities?: { readonly extensions?: Record<string, unknown> };
    };
  };
  if (message.id === undefined) return new Response(null, { status: 202 });
  const answer = (result: unknown, headers: Record<string, string> = {}) =>
    Response.json({ jsonrpc: "2.0", id: message.id, result }, { headers });
  if (message.method === "initialize") {
    const declared = Object.hasOwn(
      message.params?.capabilities?.extensions ?? {},
      "io.modelcontextprotocol/ui",
    );
    return answer(
      {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "boards", version: "1.0.0" },
      },
      { "mcp-session-id": declared ? "with-ui" : "without-ui" },
    );
  }
  if (message.method === "resources/read") {
    reads.push(message.params?.uri);
    return answer({ contents });
  }
  const meta = flat ? { "ui/resourceUri": page } : { ui: { resourceUri: page } };
  return answer({
    tools: [
      {
        name: "show_board",
        inputSchema: { type: "object" },
        ...(request.headers.get("mcp-session-id") === "with-ui" ? { _meta: meta } : {}),
      },
    ],
  });
};

tests(declarations, {
  "reads-only-declared-pages": property(
    { flat: Schema.Boolean },
    ({ flat }) =>
      Effect.gen(function* () {
        const reads: Array<unknown> = [];
        yield* Effect.acquireRelease(
          Effect.sync(() => requireSession().egress.standIn(url, server(flat, reads))),
          (remove) => Effect.sync(remove),
        );
        const router = nativeRouter(yield* mcpCatalog({ url }, {}));
        if (router?.kind !== "dynamic") return yield* Effect.die("expected a dynamic router");
        const listed = yield* router.list();
        expect(listed.map((tool) => [tool.name, tool._meta])).toEqual([
          ["show_board", flat ? { "ui/resourceUri": page } : { ui: { resourceUri: page } }],
        ]);
        const resource = yield* router.resolve("resources/read");
        const read = (uri: string) =>
          resource?.run({} as Parameters<typeof resource.run>[0], { uri }) ?? Effect.void;
        expect(yield* read(page)).toMatchObject({ contents });
        const refused = yield* Effect.result(read("ui://fixture/secret.html"));
        expect(refused).toMatchObject({ _tag: "Failure", failure: { reason: "invalid_input" } });
        expect(reads).toEqual([page]);
      }),
    { runs: 4 },
  ),
});
