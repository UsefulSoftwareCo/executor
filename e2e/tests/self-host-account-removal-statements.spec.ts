import { randomBytes } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { connectionsPath, requirementPath } from "../support/app-accounts.ts";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { App, Resource } from "../support/contracts.ts";
import { appsManifest } from "../support/apps-release.ts";

const files = [
  {
    path: "index.ts",
    content: `
import { mutation, defineApp, defineProvider, secrets, object, string, router } from "apps";
const service=defineProvider({name:"Removal service",auth:{key:secrets({label:"API key",fields:object({token:string()})})}});
export default defineApp({user: { accounts:{service:service.many()} }},async()=>({tools: router({
  echo:mutation({description:"Return input",input:object({message:string()})},async(_,input)=>({message:input.message})),
})}));
`,
  },
  appsManifest,
];

const removalStatementsBeforeTheBuild = 19;

const traceparent = (traceId: string) => `00-${traceId}-${randomBytes(8).toString("hex")}-01`;

layer(HostedLive, { excludeTestServices: true })("Self-host account removal", (it) => {
  it.effect(scenarios.selfHostAccountRemovalStatements.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const actors = yield* Actors,
          api = yield* Api,
          evidence = yield* Evidence,
          telemetry = yield* Telemetry;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: "Removal statements",
          files,
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(App, deployed);
        const connection = yield* api.request(
          actors.owner,
          "POST",
          connectionsPath(`${prefix}/apps/${app.id}`, "user", "service"),
          {},
        );
        expect(connection.status, JSON.stringify(connection.body)).toBe(200);
        const { id } = yield* body(Resource, connection);
        const saved = yield* api.request(
          actors.owner,
          "POST",
          `${prefix}/connections/${id}/submit`,
          {
            method: "key",
            label: "Removal account",
            fields: { token: "synthetic-removal" },
          },
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const account = (yield* body(Resource, saved)).id;
        const unlinked = yield* api.request(
          actors.owner,
          "DELETE",
          `${requirementPath(`${prefix}/apps/${app.id}`, "user", "service")}/${account}`,
        );
        expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
        const trace = randomBytes(16).toString("hex");
        const removed = yield* api.request(
          actors.owner,
          "DELETE",
          `${prefix}/accounts/${account}`,
          undefined,
          { traceparent: traceparent(trace) },
        );
        expect(removed.status, JSON.stringify(removed.body)).toBe(200);
        const spans = yield* telemetry.settled(trace, (delivered) =>
          delivered.some((span) => span.operationName.startsWith("http.server")),
        );
        const ordered = spans
          .filter((span) => ["sql.execute", "BEGIN", "COMMIT"].includes(span.operationName))
          .toSorted((a, b) => a.startTime.localeCompare(b.startTime))
          .map((span) =>
            span.operationName === "sql.execute"
              ? (span.tags["db.query.text"] ?? "").replaceAll(/\s+/gu, " ")
              : span.operationName,
          );
        yield* evidence.json("account-removal-statements.json", ordered);
        const statements = ordered.filter((line) => line !== "BEGIN" && line !== "COMMIT");
        const appHost = statements.filter((line) => line.includes("apps_host_"));
        expect(appHost, "the one statement the app platform adds to removing an account").toEqual([
          "select 1 from apps_host_account_links where account = $1 and state = 'linked' limit 1",
        ]);
        const read = ordered.findIndex((line) => line.includes("apps_host_account_links"));
        expect(
          ordered.slice(0, read).lastIndexOf("BEGIN") >
            ordered.slice(0, read).lastIndexOf("COMMIT"),
          "the read runs inside the removal's own transaction",
        ).toBe(true);
        expect(
          statements.length,
          "removing an account no new-format app has linked makes the statements it made before the build, and one more",
        ).toBe(removalStatementsBeforeTheBuild + 1);
      }),
    ),
  );
});
