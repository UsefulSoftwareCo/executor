import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { hostedRedaction } from "../support/records-redaction-proof.ts";

layer(HostedLive, { excludeTestServices: true })("Cloud records redaction", (it) => {
  it.effect(
    scenarios.cloudAppsRecordsRedactCredentials.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, app, token, secret, trace, run } = yield* hostedRedaction;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const other = yield* body(
            Schema.Struct({ id: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Redaction reader ${suffix}`,
              slug: `redaction-reader-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
          );
          const under = `/api/organizations/${other.id}/apps/${app.id}`;
          const runPath = encodeURIComponent(run);
          const routes = [
            ["GET", "/records/calls?kind=tool", undefined],
            ["GET", `/records/traces/${trace}`, undefined],
            ["GET", "/runs?name=Leak", undefined],
            ["GET", `/runs/${runPath}`, undefined],
            ["POST", "/records/query", { sql: "SELECT * FROM records_invocations" }],
            ["POST", `/runs/${runPath}/rerun`, undefined],
          ] as const;
          const tried: Array<{ route: string; status: number }> = [];
          for (const [method, path, payload] of routes) {
            const answer = yield* api.request(actors.member, method, `${under}${path}`, payload);
            const text = JSON.stringify(answer.body) ?? "";
            tried.push({
              route: `${method} <B>/apps/<A app>${path.replace(trace, "<trace>").replace(runPath, "<run>")}`,
              status: answer.status,
            });
            expect([401, 403, 404], `${method} ${path}: ${answer.status} ${text}`).toContain(
              answer.status,
            );
            expect(text.includes(token), `${method} ${path} never holds the key`).toBe(false);
            expect(text.includes(secret), `${method} ${path} never holds the secret`).toBe(false);
            expect(text, `${method} ${path} shows nothing of A's records`).not.toContain(
              "<redacted>",
            );
          }
          yield* evidence.json("other-organisation.json", tried);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    20 * 60_000,
  );
});
