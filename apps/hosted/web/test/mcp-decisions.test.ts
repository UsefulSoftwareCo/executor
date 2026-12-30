import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { mcpAuthorization, mcpForbiddenMessage } from "../src/contracts/auth-client.ts";
import declarations from "./mcp-decisions.verifies.ts";

tests(declarations, {
  "browser-origin": property(
    {},
    () =>
      Effect.gen(function* () {
        const requests: Request[] = [];
        const client = mcpAuthorization({
          headers: {},
          customFetchImpl: (url, init) => {
            requests.push(new Request(url, init));
            return Promise.resolve(
              Response.json({ code: "MCP_BROWSER_REQUEST_REJECTED" }, { status: 403 }),
            );
          },
        });
        for (const accept of [true, false]) {
          const decision = { accept, organization: "team", settings: undefined };
          const consent = yield* Effect.promise(() =>
            client.consent({ ...decision, query: "client_id=example" }),
          );
          const device = yield* Effect.promise(() =>
            client.decideDevice({ ...decision, userCode: "BCDF-GHJK" }),
          );
          for (const result of [consent, device]) {
            expect(result.error).toMatchObject({
              status: 403,
              code: "MCP_BROWSER_REQUEST_REJECTED",
            });
          }
          const pair = requests.splice(0);
          expect(pair.map((request) => new URL(request.url).pathname)).toEqual([
            "/api/auth/oauth2/consent",
            "/api/auth/device/decide",
          ]);
          for (const request of pair) {
            expect(request.method).toBe("POST");
            expect(request.referrerPolicy).toBe("origin");
            expect(request.headers.get("x-executor-organization")).toBe(accept ? "team" : null);
          }
        }
        expect(mcpForbiddenMessage("MCP_BROWSER_REQUEST_REJECTED")).toContain("another browser");
        expect(mcpForbiddenMessage("MCP_ORGANIZATION_ACCESS_DENIED")).toContain(
          "this organization",
        );
        expect(mcpForbiddenMessage("SESSION_ORGANIZATION_ONLY")).toContain("your browser");
        expect(mcpForbiddenMessage("VIEWER_CHANGED")).toContain("Reload");
        expect(mcpForbiddenMessage(undefined)).not.toContain("organization");
      }),
    { runs: 1 },
  ),
});
