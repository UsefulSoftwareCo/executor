import { expect } from "@effect/vitest";
import { appOfBeta123, localHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./retired-local-command.verifies.ts";

const sentence =
  "This app started a program on this computer in an earlier beta. Executor no longer does that: remove this app.";

const deployed = (options: { readonly savedList: boolean }) =>
  Effect.gen(function* () {
    const { files, commandRan } = yield* appOfBeta123(options);
    const host = yield* localHost;
    const agent = yield* host.http();
    const response = yield* agent.execute(
      Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
        owner: "local",
        name: "Browser",
        files,
      }),
    );
    expect(response.status, yield* response.text).toBe(200);
    const mcp = yield* host.mcp;
    const called = yield* mcp.callTool("call", {
      calls: { path: "tools.browser.browser_click", input: {} },
    });
    return { mcp, called: JSON.stringify(called), commandRan };
  });

tests(declarations, {
  "says-what-to-do": () =>
    Effect.gen(function* () {
      const { mcp, called, commandRan } = yield* deployed({ savedList: false });
      expect(called).toContain(sentence);
      const listed = yield* mcp.callTool("search", { query: "click", namespace: "browser" });
      expect(JSON.stringify(listed)).toContain(sentence);
      expect(yield* commandRan, "the command ran").toBe(false);
    }),
  "a-saved-list-starts-nothing": () =>
    Effect.gen(function* () {
      const { mcp, called, commandRan } = yield* deployed({ savedList: true });
      const requestId = /"requestId":"([^"]+)"/u.exec(called)?.[1];
      expect(requestId, called).toBeDefined();
      const approved = yield* mcp.callTool("resume", {
        requestId,
        response: { action: "accept", content: {} },
      });
      expect(JSON.stringify(approved)).toContain(sentence);
      expect(yield* commandRan, "the command ran").toBe(false);
    }),
});
