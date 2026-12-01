import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { Actors } from "../support/actors.ts";
import { Target } from "../support/platform.ts";
import { Api, body } from "../support/api.ts";
import { waitForAppUrl } from "../support/app-pages.ts";
import { appsManifest } from "../support/apps-release.ts";
import { Browser } from "../support/browser.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { App } from "../support/contracts.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { scenarios } from "../test-plan.ts";

const source = (answer: string) => `import { defineApp, object, string, query, router } from "apps";
export default defineApp({}, {
  tools: router({ answer: query({ input: object({}), output: string() }, async () => ${JSON.stringify(answer)}) }),
});`;

const files = (answer: string) => [
  { path: "index.ts", content: source(answer) },
  { path: "ui/index.html", content: `<!doctype html><h1>${answer}</h1>` },
  appsManifest,
];

const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });

const traceparent = () => {
  const traceId = randomBytes(16).toString("hex");
  return { traceId, header: `00-${traceId}-${randomBytes(8).toString("hex")}-01` };
};

const atAddress = (origin: string, host: string, path: string, headers: Record<string, string>) =>
  Effect.callback<{ readonly status: number; readonly text: string }>((resume) => {
    const server = new URL(origin);
    let text = "";
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "GET",
        headers: { ...headers, host },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
        });
        response.on("end", () =>
          resume(Effect.succeed({ status: response.statusCode ?? 0, text })),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.die(error)));
    sent.end();
  });

layer(HostedLive, { excludeTestServices: true })("Today's apps without the app host", (it) => {
  it.effect(scenarios.selfHostAppsTodayWithoutHost.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          evidence = yield* Evidence,
          telemetry = yield* Telemetry,
          mcp = yield* McpClient,
          browser = yield* Browser,
          target = yield* Target;
        const organization = actors.organization.id;
        const prefix = `/api/organizations/${organization}`;
        const statementsIn = (traceId: string) =>
          Effect.map(telemetry.query(traceId), (result) => {
            const byId = new Map(result.data.map(({ span }) => [span.spanId, span]));
            const underRuntime = (spanId: string | null) => {
              const visited = new Set<string>();
              let parent = spanId;
              while (parent !== null && !visited.has(parent)) {
                visited.add(parent);
                const span = byId.get(parent);
                if (span === undefined) return false;
                if (span.operationName.startsWith("runtime.")) return true;
                parent = span.parentSpanId ?? null;
              }
              return false;
            };
            return {
              answered: result.data.some(
                (entry) => entry.span.tags["http.response.status_code"] !== undefined,
              ),
              statements: result.data
                .filter(
                  ({ span }) =>
                    span.operationName === "sql.execute" && !underRuntime(span.parentSpanId),
                )
                .toSorted(
                  (left, right) =>
                    Date.parse(left.span.startTime) - Date.parse(right.span.startTime),
                )
                .map(({ span }) => String(span.tags["db.query.text"] ?? "").replace(/\s+/g, " ")),
            };
          });
        const statementsOf = (traceId: string) =>
          statementsIn(traceId).pipe(
            Effect.flatMap((read) =>
              read.answered && read.statements.length > 0
                ? Effect.void
                : Effect.fail(new Error("The request's server trace must reach the collector")),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
            Effect.andThen(Effect.sleep("2 seconds")),
            Effect.andThen(statementsIn(traceId)),
            Effect.map((read) => read.statements),
          );
        const lastRequest = (path: string) =>
          Effect.gen(function* () {
            const request = (yield* evidence.requests)
              .filter((entry) => entry.path === path)
              .at(-1);
            if (request === undefined)
              return yield* Effect.die(new Error(`Request evidence for ${path} is missing`));
            return request;
          });

        const name = `Today without host ${randomUUID().slice(0, 8)}`;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name,
          files: files("first"),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(App, deployed);
        const path = `${prefix}/apps/${app.id}`;

        const listed = yield* api.request(actors.owner, "GET", `${prefix}/apps`);
        expect(listed.status, JSON.stringify(listed.body)).toBe(200);
        expect(JSON.stringify(listed.body)).toContain(app.id);
        const list = yield* statementsOf((yield* lastRequest(`${prefix}/apps`)).traceId);

        const opened = yield* api.request(actors.owner, "GET", path);
        expect(opened.status, JSON.stringify(opened.body)).toBe(200);
        const open = yield* statementsOf((yield* lastRequest(path)).traceId);

        const url = yield* waitForAppUrl(actors.owner, `${path}/ui`);
        const appOrigin = new URL(url).origin;
        yield* browser.login(actors.owner);
        yield* browser.use("Open the app at its own address", (page) =>
          page.goto(url).then(() => page.getByRole("heading", { name: "first" }).waitFor()),
        );
        const cookie = (yield* browser.use("Read the app session", (page) =>
          page.context().cookies(appOrigin),
        ))
          .filter((found) => found.name.endsWith("executor_app"))
          .map((found) => `${found.name}=${found.value}`)
          .join("; ");
        expect(cookie).not.toBe("");
        const pageTrace = traceparent();
        const served = yield* atAddress(target.metadata.origin, new URL(url).host, "/", {
          cookie,
          traceparent: pageTrace.header,
        });
        expect(served.status, served.text.slice(0, 300)).toBe(200);
        expect(served.text).toContain("first");
        const page = yield* statementsOf(pageTrace.traceId);

        const created = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
          name: "Today without host",
        });
        expect(created.status).toBe(200);
        const token = yield* body(Token, created);
        yield* Effect.addFinalizer(() =>
          api
            .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: token.id })
            .pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(token.key, "pat", { organization });
        const code = `return await tools[${JSON.stringify(app.slug)}].answer({})`;
        const called = yield* client.use("Call the today's app's tool", (client, signal) =>
          client.callTool({ name: "execute", arguments: { code } }, undefined, { signal }),
        );
        expect(JSON.stringify(called.structuredContent)).toContain("first");
        const call = yield* statementsOf((yield* lastRequest("/mcp")).traceId);

        const redeployed = yield* api.request(actors.owner, "POST", `${path}/deploy`, {
          files: files("second"),
        });
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        const deploy = yield* statementsOf((yield* lastRequest(`${path}/deploy`)).traceId);

        const removed = yield* api.request(actors.owner, "DELETE", path);
        expect(removed.status, JSON.stringify(removed.body)).toBe(200);
        const remove = yield* statementsOf((yield* lastRequest(path)).traceId);

        const recorded = { list, open, page, call, deploy, remove };
        yield* evidence.json("today-without-host-statements.json", recorded);
        yield* Effect.logInfo(`today-without-host-statements ${JSON.stringify(recorded)}`);
        for (const [step, statements] of Object.entries({ list, open, page, call, deploy }))
          expect(
            statements.filter((statement) => statement.includes("apps_host")),
            `${step} asks nothing of the app host`,
          ).toEqual([]);
        const removeAsks = remove.filter((statement) => statement.includes("apps_host"));
        expect(removeAsks.length, "remove asks the app host at most once").toBeLessThanOrEqual(1);
        for (const statement of removeAsks)
          expect(statement, "remove's one question is whether the app is active there").toContain(
            "apps_host_active",
          );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
