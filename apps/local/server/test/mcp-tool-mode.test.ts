import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { defaultToolMode } from "@executor-js/mcp/tool-mode";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-tool-mode.verifies.ts";

const ToolModeOf = Schema.fromJsonString(Schema.Struct({ toolMode: Schema.String }));
const Connections = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ id: Schema.String, toolMode: Schema.String })),
);

const client = Effect.gen(function* () {
  const host = yield* localHost;
  const http = yield* host.http();
  const send = (request: HttpClientRequest.HttpClientRequest) =>
    http.execute(request).pipe(
      Effect.flatMap((response) =>
        response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
      ),
      Effect.scoped,
    );
  const toolModeOf = (request: HttpClientRequest.HttpClientRequest) =>
    send(request).pipe(
      Effect.map(({ status, text }) => {
        expect({ status, text }).toEqual({ status: 200, text });
        return Schema.decodeUnknownSync(ToolModeOf)(text).toolMode;
      }),
    );
  return { send, toolModeOf };
});
const whoami = (query: string) => HttpClientRequest.get(`/mcp/whoami${query}`);
const connections = "/dashboard/api/mcp/connections";
const save = (method: "post" | "put", path: string, body: { readonly [key: string]: unknown }) =>
  (method === "post" ? HttpClientRequest.post(path) : HttpClientRequest.put(path)).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
  );

tests(declarations, {
  "administrator-key-uses-url-tool-mode": () =>
    Effect.gen(function* () {
      const { send, toolModeOf } = yield* client;
      expect(yield* toolModeOf(whoami(""))).toBe(defaultToolMode);
      expect(yield* toolModeOf(whoami("?tool_mode=all-tools"))).toBe("all-tools");
      expect(yield* toolModeOf(whoami("?elicitation_mode=native&tool_mode=legacy"))).toBe("legacy");
      expect(yield* toolModeOf(whoami("?tool_mode=per-app&elicitation_mode=browser"))).toBe(
        "per-app",
      );
      for (const refused of ["?tool_mode=all-tools&tool_mode=all-tools", "?tool_mode=everything"])
        expect((yield* send(whoami(refused))).status).toBe(400);
    }),
  "connection-keeps-tool-mode": () =>
    Effect.gen(function* () {
      const { send, toolModeOf } = yield* client;
      expect(
        yield* toolModeOf(save("post", connections, { id: "plain", name: "Plain", apps: [] })),
      ).toBe(defaultToolMode);
      expect(
        yield* toolModeOf(
          save("post", connections, {
            id: "chosen",
            name: "Chosen",
            apps: [],
            toolMode: "per-app",
          }),
        ),
      ).toBe("per-app");
      expect(
        yield* toolModeOf(save("put", `${connections}/chosen`, { name: "Renamed", apps: [] })),
      ).toBe("per-app");
      expect(
        yield* toolModeOf(
          save("put", `${connections}/plain`, { name: "Plain", apps: [], toolMode: "legacy" }),
        ),
      ).toBe("legacy");
      const listed = yield* send(HttpClientRequest.get(connections));
      expect(listed.status).toBe(200);
      expect(
        Object.fromEntries(
          Schema.decodeUnknownSync(Connections)(listed.text).map((item) => [
            item.id,
            item.toolMode,
          ]),
        ),
      ).toEqual({ plain: "legacy", chosen: "per-app" });
    }),
});
