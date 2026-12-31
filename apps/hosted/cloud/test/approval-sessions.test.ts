import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { mcpBrowserGrantError } from "@executor-js/hosted-server";
import { Effect } from "effect";
import { origin, startAuthHost } from "../../server/testing/auth-host.ts";
import { mcpBrowserGrantRpc } from "../src/infrastructure/mcp-browser-grant.ts";
import declarations from "./approval-sessions.verifies.ts";

tests(declarations, {
  "answers-only-for-the-person": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("operators");
        const created = yield* Effect.promise(() =>
          host.owner.send("POST", "/api-key/create", {
            name: "agent",
            metadata: { organization: host.team },
          }),
        );
        const key: { id: string } = yield* Effect.promise(() => created.json());
        const grant = `pat:${encodeURIComponent(
          JSON.stringify({ token: key.id, organization: host.team, mode: "browser" }),
        )}`;
        const rpc = mcpBrowserGrantRpc((headers, id) =>
          Effect.tryPromise({
            try: () => host.api().getMcpBrowserAccess({ headers, body: { id } }),
            catch: mcpBrowserGrantError,
          }),
        );
        const lookup = (cookie: string) =>
          rpc.mcpBrowserGrant(
            [
              ["cookie", cookie],
              ["origin", origin],
            ],
            grant,
            {},
          );
        expect(yield* lookup(host.owner.cookie())).toMatchObject({
          _tag: "McpBrowserGranted",
          access: { userId: host.owner.id },
        });
        const visit = yield* Effect.promise(host.impersonate);
        expect(yield* Effect.promise(visit.viewer)).toBe(host.owner.id);
        expect(yield* lookup(visit.cookie())).toEqual({ _tag: "McpApprovalForbidden" });
        expect(yield* Effect.promise(visit.viewer)).toBe(host.owner.id);
      }),
    { runs: 1 },
  ),
});
