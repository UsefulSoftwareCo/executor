import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import {
  builtInPageFiles,
  expectBuiltInPage,
  servedBuiltInPage,
} from "../support/built-in-page-app.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { cloudPagesSetup, openPrivateApp, waitForAppUrl } from "../support/app-pages.ts";
import { Browser } from "../support/browser.ts";
import { Echo, TABLE_METHODS, echoApp, methodsApp } from "../support/echo-app.ts";
import { Evidence } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Target, driver } from "../support/platform.ts";
import { FixtureActors, fixtureRequest } from "../sdk/fixtures.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const SignedIn = Schema.Struct({ user: Schema.Struct({ id: Schema.String }) });
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

interface RawAnswer {
  readonly status: number;
  readonly location: string | null;
  readonly text: string;
}

const raw = (url: string, init: RequestInit & { readonly label?: string } = {}) =>
  driver(`${init.method ?? "GET"} ${init.label ?? new URL(url).pathname}`, () =>
    fetch(url, { ...init, redirect: "manual" }).then((response) =>
      response.text().then((text): RawAnswer => ({
        status: response.status,
        location: response.headers.get("location"),
        text: text.slice(0, 2000),
      })),
    ),
  );

const signInAt = (url: string) =>
  Effect.gen(function* () {
    const browser = yield* Browser;
    yield* openPrivateApp(url);
    const origin = new URL(url).origin;
    const cookies = yield* browser.use("Read the member's session at the app", (page) =>
      page.context().cookies(origin),
    );
    const own = cookies.filter((cookie) => cookie.name.endsWith("executor_app"));
    expect(own.length).toBeGreaterThan(0);
    return {
      header: own.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
      values: own.map((cookie) => cookie.value),
    };
  });

const fetched = (url: string) =>
  driver(`GET ${new URL(url).pathname}`, () =>
    fetch(url, { headers: { accept: "text/html" }, redirect: "manual" }).then((response) =>
      response.arrayBuffer().then((bytes) => ({
        status: response.status,
        type: response.headers.get("content-type") ?? "",
        bytes: Buffer.from(bytes),
      })),
    ),
  ).pipe(Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 }));

layer(HostedLive, { excludeTestServices: true })("Cloud app pages", (it) => {
  it.effect(scenarios.cloudAppsBuiltPage.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
        const files = (yield* readAppDirectory("packages/apps-next/example")).flatMap((file) =>
          file.path === "index.ts"
            ? [
                {
                  ...file,
                  content: file.content.replace(
                    'Access.declare({ public: ["/webhooks/ping"] })',
                    'Access.declare({ public: ["/", "/logo.png", "/webhooks/ping"] })',
                  ),
                },
              ]
            : file.path === "package.json"
              ? [
                  {
                    ...file,
                    content: JSON.stringify({
                      ...(JSON.parse(file.content) as Record<string, unknown>),
                      devDependencies: undefined,
                    }),
                  },
                ]
              : file.path === "ui/vite.config.ts"
                ? [{ ...file, content: 'throw new Error("the app\'s build ran on the host");\n' }]
                : [file],
        );
        const app = yield* deploy(actors.owner, `Built page ${randomUUID().slice(0, 8)}`, [
          ...files,
          {
            path: "ui/dist/index.html",
            content: '<!doctype html><title>Built before the deploy</title><img src="/logo.png">\n',
          },
          { path: "ui/dist/logo.png", content: png.toString("base64"), encoding: "base64" },
        ]);
        const url = yield* pageUrlOf(app);
        const page = yield* fetched(`${url}/`);
        expect(page.status, page.bytes.toString()).toBe(200);
        expect(page.bytes.toString()).toContain("Built before the deploy");
        const logo = yield* fetched(`${url}/logo.png`);
        expect(logo.status).toBe(200);
        expect(logo.type).toContain("image/png");
        expect(Buffer.compare(logo.bytes, png)).toBe(0);
        const closed = yield* fetched(`${url}/notes`);
        expect([302, 401]).toContain(closed.status);
      }),
    ),
  );

  it.effect(scenarios.cloudAppsBuiltInPageOverMcp.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, agent } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
          (file) => file.path === "package.json",
        );
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const owner = yield* agent(actors.owner, "owner");
        const deployed = yield* owner.tool(
          "Deploy an app with a page over MCP",
          "call",
          {
            calls: {
              path: "tools.executor.apps.deploy",
              input: {
                body: {
                  name: `Built-in page ${randomUUID().slice(0, 8)}`,
                  files: builtInPageFiles(manifest),
                },
              },
            },
          },
          Schema.Struct({
            execution: Schema.Struct({
              ok: Schema.Literal(true),
              value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
            }),
          }),
        );
        const answer = deployed.execution.value.value as {
          readonly id: string;
          readonly address: { readonly url: string };
          readonly warnings?: ReadonlyArray<{ readonly code: string }>;
        };
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${answer.id}`).pipe(Effect.ignore),
        );
        const fetchText = (path: string) =>
          driver(`GET ${path}`, () =>
            fetch(new URL(path, answer.address.url), {
              headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
              redirect: "manual",
            }).then((response) => response.text()),
          ).pipe(
            Effect.retry({
              while: () => true,
              schedule: Schedule.spaced("2 seconds"),
              times: 10,
            }),
          );
        const served = yield* servedBuiltInPage(fetchText);
        yield* evidence.json("built-in-page.json", {
          warnings: answer.warnings ?? [],
          script: served.script,
          stylesheet: served.stylesheet,
          html: served.html,
        });
        expect(
          (answer.warnings ?? []).map((warning) => warning.code),
          "the page is built, not left unbuilt",
        ).not.toContain("PageNotBuilt");
        expectBuiltInPage(served);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.cloudAppsSignedInPerson.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, everyone, addressOf } = yield* cloudPagesSetup;
        const browser = yield* Browser,
          evidence = yield* Evidence;
        const app = yield* deploy(
          actors.owner,
          `Echo ${randomUUID().slice(0, 8)}`,
          echoApp("cloud-echo"),
        );
        yield* everyone(app.id);
        const member = (yield* body(
          SignedIn,
          yield* api.request(actors.member, "GET", "/api/auth/get-session"),
        )).user;
        const url = addressOf(app);
        yield* browser.login(actors.member);
        yield* openPrivateApp(`${url}/echo`);
        const seen = yield* browser.use("The app answers the signed-in member", (page) =>
          page.evaluate(() =>
            fetch("/echo").then((response) =>
              response.text().then((text) => ({ status: response.status, text })),
            ),
          ),
        );
        expect(seen.status, seen.text).toBe(200);
        const echoed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Echo))(seen.text);
        yield* evidence.json("what-the-app-saw.json", echoed);
        expect(echoed.user).toBe(member.id);
        expect(Object.keys(echoed.headers)).not.toContain("cookie");
        expect(Object.keys(echoed.headers)).not.toContain("authorization");
        const session = yield* browser.use("The page reads its session", (page) =>
          page.evaluate(() =>
            fetch("/_executor/session").then((response) =>
              response.text().then((text) => ({ status: response.status, text })),
            ),
          ),
        );
        expect(session.status, session.text).toBe(200);
        expect(session.text).toContain(member.id);
        const anonymous = yield* fetched(`${url}/echo`);
        expect(anonymous.bytes.toString()).not.toContain(member.id);
        expect([302, 401]).toContain(anonymous.status);
      }),
    ),
  );

  it.effect(
    scenarios.cloudAppsAddressSessions.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, everyone, addressOf } = yield* cloudPagesSetup;
          const browser = yield* Browser,
            evidence = yield* Evidence;
          const origin = (yield* Target).metadata.origin;
          const suffix = randomUUID().slice(0, 8);
          const first = yield* deploy(actors.owner, `Echo A ${suffix}`, echoApp("echo-a"));
          const second = yield* deploy(actors.owner, `Echo B ${suffix}`, echoApp("echo-b"));
          yield* everyone(first.id);
          yield* everyone(second.id);
          const member = (yield* body(
            SignedIn,
            yield* api.request(actors.member, "GET", "/api/auth/get-session"),
          )).user;

          const created = yield* api.request(
            actors.member,
            "POST",
            "/api/auth/organization/create",
            {
              name: `Sessions ${suffix}`,
              slug: `sessions-${suffix}`,
              keepCurrentActiveOrganization: true,
            },
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const other = yield* body(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
            created,
          );
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.member, "DELETE", `/api/organizations/${other.id}`)
              .pipe(Effect.ignore),
          );
          const elsewhereDeployed = yield* api.request(
            actors.member,
            "POST",
            `/api/organizations/${other.id}/apps/deploy`,
            {
              name: `Echo C ${suffix}`,
              files: [
                ...echoApp("echo-c"),
                { path: "ui/dist/index.html", content: "<!doctype html><title>Echo C</title>\n" },
              ],
            },
          );
          expect(elsewhereDeployed.status, JSON.stringify(elsewhereDeployed.body)).toBe(200);
          const elsewhere = yield* body(Deployed, elsewhereDeployed);
          const elsewhereUrl = yield* waitForAppUrl(
            actors.member,
            `/api/organizations/${other.id}/apps/${elsewhere.id}/ui`,
          );
          expect(elsewhereUrl).toBe(
            addressOf(elsewhere).replace(`.${actors.organization.slug}.`, `.${other.slug}.`),
          );

          yield* browser.login(actors.member);
          const session = yield* signInAt(`${addressOf(first)}/echo`);
          const own = yield* raw(`${addressOf(first)}/echo`, {
            headers: { cookie: session.header },
          });
          expect(own.status, own.text).toBe(200);
          expect(
            (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Echo))(own.text)).user,
          ).toBe(member.id);

          const answers: Record<string, RawAnswer> = { "the app it was made at": own };
          answers["another app in the same organisation"] = yield* raw(
            `${addressOf(second)}/echo`,
            {
              headers: { cookie: session.header },
            },
          );
          answers["an app of a second organisation the member belongs to"] = yield* raw(
            `${elsewhereUrl}/echo`,
            { headers: { cookie: session.header } },
          );
          const productPath = `${origin}/api/organizations/${actors.organization.id}/apps`;
          for (const [index, value] of session.values.entries()) {
            answers[`the product API, as its session cookie (${index})`] = yield* raw(productPath, {
              headers: { cookie: `better-auth.session_token=${value}` },
            });
            answers[`the product API, as a bearer token (${index})`] = yield* raw(productPath, {
              headers: { authorization: `Bearer ${value}` },
            });
          }
          yield* evidence.json("replayed-session-answers.json", answers);

          for (const [where, answer] of Object.entries(answers)) {
            if (where === "the app it was made at") continue;
            expect(answer.text, where).not.toContain(member.id);
            if (where.startsWith("the product API"))
              expect([401, 403], `${where}: ${answer.text}`).toContain(answer.status);
            else expect([302, 401, 403], `${where}: ${answer.text}`).toContain(answer.status);
          }
        }),
      ),
    300_000,
  );

  it.effect(scenarios.cloudAppsAddressMethods.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, everyone, addressOf } = yield* cloudPagesSetup;
        const browser = yield* Browser,
          evidence = yield* Evidence;
        const app = yield* deploy(
          actors.owner,
          `Methods ${randomUUID().slice(0, 8)}`,
          methodsApp("methods"),
        );
        yield* everyone(app.id);
        const startedAt = Date.now();
        const url = addressOf(app);
        yield* browser.login(actors.member);
        const session = yield* signInAt(`${url}/closed`);
        const outcomes: Array<{
          readonly method: string;
          readonly path: string;
          readonly signedIn: boolean;
          readonly answer: RawAnswer;
        }> = [];
        for (const signedIn of [false, true])
          for (const path of ["/open", "/closed"])
            for (const method of TABLE_METHODS) {
              const payload = method === "GET" ? undefined : `${method} ${path}`;
              const answer = yield* raw(`${url}${path}`, {
                method,
                headers: {
                  ...(signedIn ? { cookie: session.header, origin: url } : {}),
                  ...(payload === undefined ? {} : { "content-type": "application/octet-stream" }),
                },
                ...(payload === undefined ? {} : { body: payload }),
              });
              outcomes.push({ method, path, signedIn, answer });
              if (path === "/open" || signedIn) {
                expect(
                  answer.status,
                  `${method} ${path} signed in: ${signedIn}: ${answer.text}`,
                ).toBe(207);
                expect(JSON.parse(answer.text)).toEqual({
                  method,
                  bytes: payload === undefined ? 0 : new TextEncoder().encode(payload).length,
                });
              } else
                expect([401, 302, 403], `${method} ${path} with no session`).toContain(
                  answer.status,
                );
            }
        const large = "x".repeat(4 * 1024 * 1024);
        const big = yield* raw(`${url}/open`, { method: "POST", body: large, label: "4 MB body" });
        expect(big.status, big.text.slice(0, 300)).toBe(207);
        expect(JSON.parse(big.text)).toEqual({ method: "POST", bytes: large.length });
        const encoder = new TextEncoder();
        const chunked = yield* raw(`${url}/open`, {
          method: "PUT",
          label: "chunked body",
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode("sent in "));
              controller.enqueue(encoder.encode("chunks"));
              controller.close();
            },
          }),
          duplex: "half",
        } as RequestInit);
        expect(chunked.status, chunked.text).toBe(207);
        expect(JSON.parse(chunked.text)).toEqual({ method: "PUT", bytes: 14 });
        yield* evidence.json("outcomes.json", outcomes);

        const fixtures = (yield* Target).fixtures;
        if (fixtures === undefined) return yield* Effect.die("Cloud runs own a fixture control");
        const outsideId = randomUUID().replaceAll("-", "");
        yield* Effect.addFinalizer(() =>
          fixtureRequest(fixtures, "/remove", { id: outsideId }).pipe(Effect.orDie),
        );
        const outside = yield* fixtureRequest(fixtures, "/actors", {
          id: outsideId,
          label: "Address methods outsider",
        }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(FixtureActors)));
        expect(outside.organization.id).not.toBe(actors.organization.id);
        const outsiderCookie = outside.actors.member.cookies;
        const otherSite = "https://elsewhere.example";
        const rowsAsked = [
          { row: 1, who: "nobody", path: "/open", headers: {} },
          { row: 2, who: "nobody", path: "/closed", headers: {} },
          {
            row: 3,
            who: "a member",
            path: "/closed",
            headers: { cookie: session.header, origin: otherSite },
          },
          { row: 4, who: "a member", path: "/closed", headers: { cookie: session.header } },
          { row: 5, who: "a second organisation's member", path: "/open", headers: {} },
          { row: 6, who: "a second organisation's member", path: "/closed", headers: {} },
          {
            row: 7,
            who: "a second organisation's member",
            path: "/closed",
            headers: { cookie: outsiderCookie, origin: otherSite },
          },
          {
            row: 8,
            who: "a second organisation's member",
            path: "/closed",
            headers: { cookie: outsiderCookie },
          },
        ] as const;
        const answered: Array<{
          readonly row: number;
          readonly who: string;
          readonly request: string;
          readonly status: number;
          readonly body: string;
        }> = [];
        for (const asked of rowsAsked) {
          const ask = raw(`${url}${asked.path}`, {
            method: "POST",
            label: `row ${asked.row}`,
            headers: {
              "content-type": "application/octet-stream",
              ...(asked.headers as Readonly<Record<string, string>>),
            },
            body: `row ${asked.row}`,
          });
          const first = yield* ask;
          const answer =
            first.status === 429
              ? yield* Effect.sleep(
                  `${Number((JSON.parse(first.text) as { readonly retryAfterSeconds?: number }).retryAfterSeconds ?? 1) + 1} seconds`,
                ).pipe(Effect.andThen(ask))
              : first;
          answered.push({
            row: asked.row,
            who: asked.who,
            request: `POST ${asked.path}${"origin" in asked.headers ? ` Origin ${otherSite}` : " no Origin"}${"cookie" in asked.headers ? " with a session" : " no session"}`,
            status: answer.status,
            body: answer.text.slice(0, 200),
          });
        }
        yield* evidence.json("unsafe-method-rows.json", answered);
        for (const row of answered) {
          if (row.request.startsWith("POST /open")) {
            expect(row.status, `row ${row.row}: ${row.body}`).toBe(207);
            expect(JSON.parse(row.body)).toEqual({
              method: "POST",
              bytes: `row ${row.row}`.length,
            });
          } else {
            expect([302, 401, 403, 404], `row ${row.row}: ${row.body}`).toContain(row.status);
            expect(row.body, `row ${row.row}`).not.toContain('"method":"POST"');
          }
        }

        const Recorded = Schema.Struct({
          calls: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
        });
        const expected = [
          ...TABLE_METHODS.map((method) => `${method} /open`),
          ...TABLE_METHODS.map((method) => `${method} /open`),
          ...TABLE_METHODS.map((method) => `${method} /closed`),
          "GET /closed",
          "POST /open",
          "PUT /open",
          "POST /open",
          "POST /open",
        ].sort();
        const names = yield* api
          .request(
            actors.owner,
            "GET",
            `/api/organizations/${actors.organization.id}/apps/${app.id}/records/calls?kind=request&since=${new Date(startedAt).toISOString()}&limit=200`,
          )
          .pipe(
            Effect.flatMap((response) => body(Recorded, response)),
            Effect.map((recorded) => recorded.calls.map((call) => call.name ?? "").sort()),
            Effect.filterOrFail(
              (found) => found.length >= expected.length,
              () => new Error("the records are not all written yet"),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
          );
        yield* evidence.json("recorded.json", names);
        expect(names).toEqual(expected);
      }),
    ),
  );
});
