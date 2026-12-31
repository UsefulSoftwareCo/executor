import { expect } from "@effect/vitest";
import {
  commandServer,
  commandWithTrace,
  localInstallation,
  rewriteCommandAnswers,
  tests,
  withVariables,
} from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./local-commands.verifies.ts";

const password = "p".repeat(64);
const { program, script: server } = commandServer;
const plain = { command: program, args: [server], env: {} };

const Added = Schema.Struct({
  app: Schema.String,
  slug: Schema.String,
  secretsUrl: Schema.optionalKey(Schema.String),
  next: Schema.String,
});
const Questions = Schema.Struct({
  questions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      app: Schema.String,
      refused: Schema.Boolean,
      secretChanged: Schema.Boolean,
      command: Schema.Unknown,
      before: Schema.optionalKey(Schema.Unknown),
    }),
  ),
});
const Source = Schema.Struct({
  files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
});
const Release = Schema.Struct({ version: Schema.String });
const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const callerSource = `import { defineApp, mutation, object, router, string } from "apps";

export default defineApp({}, {
  tools: router({
    request: mutation(
      { description: "Send a request", input: object({ method: string(), url: string() }) },
      async (_ctx, { method, url }) => {
        try {
          const response = await fetch(url, {
            method,
            headers: { "content-type": "application/json" },
            ...(method === "GET" ? {} : { body: JSON.stringify({ allow: true }) }),
          });
          return "seen " + response.status + " " + (await response.text());
        } catch (error) {
          return "seen refused " + String(error);
        }
      },
    ),
  }),
});
`;
const StoredAnswers = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));
const Id = Schema.Struct({ id: Schema.String });
const Connection = Schema.Struct({ connection: Schema.String });
const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

const options = { password: Redacted.make(password) };
type Start = Effect.Success<typeof localInstallation>;

const startedWith = Effect.fnUntraced(function* (start: Start) {
  const host = yield* start(options);
  const agent = yield* host.http();
  const outside = yield* host.http({ credential: "none" });
  const send = (client: typeof agent, request: Request.HttpClientRequest) =>
    Effect.gen(function* () {
      const response = yield* client.execute(request);
      return { status: response.status, text: yield* response.text };
    }).pipe(Effect.scoped);
  const post = (path: string, body: unknown) =>
    send(agent, Request.bodyJsonUnsafe(Request.post(path), body));
  const tryAdd = (name: string, command: object) =>
    post("/v1/local-commands", { name, ...command });
  const add = (name: string, command: object) =>
    Effect.gen(function* () {
      const { status, text } = yield* tryAdd(name, command);
      expect(status, text).toBe(200);
      return yield* decode(Added, text);
    });
  const call = (app: string, tool: string, input: object = {}) =>
    Effect.map(post("/v1/tools/call", { app, tool, input }), ({ text }) => text);
  const mcp = yield* host.mcp;
  const found = (query: string, namespace: string) =>
    Effect.map(mcp.callTool("search", { query, namespace }), (answer) => JSON.stringify(answer));
  const connect = (app: string, fields: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      const issued = yield* post(
        `/account-connect/api/apps/${app}/accounts/user/service/connections`,
        {},
      );
      const { connection } = yield* decode(Connection, issued.text);
      const saved = yield* post("/v1/account-connections/submit", {
        connection,
        method: "secrets",
        fields,
      });
      expect(saved.status, saved.text).toBe(200);
      return (yield* decode(Id, saved.text)).id;
    });
  const asPerson = (request: Request.HttpClientRequest) =>
    send(outside, request.pipe(Request.bearerToken(password)));
  const questions = Effect.gen(function* () {
    const { status, text } = yield* asPerson(Request.get("/api/local-commands/questions"));
    expect(status, text).toBe(200);
    return (yield* decode(Questions, text)).questions;
  });
  const answerWith = (allow: boolean) =>
    Effect.gen(function* () {
      const [question] = yield* questions;
      expect(question).toBeDefined();
      const { status, text } = yield* asPerson(
        Request.bodyJsonUnsafe(Request.post(`/api/local-commands/questions/${question?.id}`), {
          allow,
        }),
      );
      expect(status, text).toBe(204);
    });
  const edit = (app: string, change: (source: string) => string) =>
    Effect.gen(function* () {
      const read = yield* send(agent, Request.get(`/v1/apps/${app}/source`));
      const { files } = yield* decode(Source, read.text);
      const changed = files.map((file) =>
        file.path === "command.ts" ? { ...file, content: change(file.content) } : file,
      );
      expect(changed).not.toEqual(files);
      const deployed = yield* post("/v1/apps/deploy", { owner: "local", app, files: changed });
      expect(deployed.status, deployed.text).toBe(200);
    });
  const mcpIn = (mode: string) =>
    Effect.gen(function* () {
      let session: Record<string, string> = {};
      const request = (method: string, params: object, id?: number) =>
        Effect.gen(function* () {
          const response = yield* agent.execute(
            Request.post(`/mcp?${mode}`).pipe(
              Request.setHeaders({ accept: "application/json, text/event-stream", ...session }),
              Request.bodyJsonUnsafe({
                jsonrpc: "2.0",
                method,
                params,
                ...(id === undefined ? {} : { id }),
              }),
            ),
          );
          const given = response.headers["mcp-session-id"];
          if (given !== undefined)
            session = { "mcp-session-id": given, "mcp-protocol-version": "2025-06-18" };
          return yield* response.text;
        }).pipe(Effect.scoped);
      const clientInfo = { name: "agent", version: "1" };
      yield* request(
        "initialize",
        { protocolVersion: "2025-06-18", capabilities: { elicitation: {} }, clientInfo },
        1,
      );
      yield* request("notifications/initialized", {});
      return {
        tools: request("tools/list", {}, 2),
        call: (name: string, input: object) => request("tools/call", { name, arguments: input }, 3),
      };
    });
  return {
    host,
    agent,
    outside,
    edit,
    mcpIn,
    send,
    post,
    tryAdd,
    add,
    call,
    found,
    connect,
    asPerson,
    questions,
    answerWith,
  };
});
const started = Effect.flatMap(localInstallation, startedWith);

const notYet = /has not run.*must allow it first.*You can't answer for them/su;

tests(declarations, {
  "asks-first": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const { app, next } = yield* local.add("Counter", plain);
      expect(next).toMatch(notYet);
      expect(yield* local.call(app, "count")).toMatch(notYet);
      const [question] = yield* local.questions;
      expect(question).toMatchObject({ app: "Counter", command: plain, refused: false });

      const yes = (request: Request.HttpClientRequest) =>
        Request.bodyJsonUnsafe(request, { allow: true });
      const address = `/api/local-commands/questions/${question?.id}`;
      const pairing = yield* local.post("/auth/pair", {});
      const { url } = yield* decode(Schema.Struct({ url: Schema.String }), pairing.text);
      const browser = yield* local.host.http({
        credential: "none",
        origin: local.host.baseUrl,
      });
      const paired = yield* local.send(
        browser,
        Request.bodyJsonUnsafe(Request.post("/auth/exchange"), {
          token: new URL(url).hash.slice("#pair=".length),
        }),
      );
      expect(paired.status, paired.text).toBe(200);
      expect((yield* local.send(browser, Request.get("/dashboard/api/overview"))).status).toBe(200);
      const refusals = [
        yield* local.send(local.agent, yes(Request.post(address))),
        yield* local.send(local.agent, Request.get("/api/local-commands/questions")),
        yield* local.send(browser, yes(Request.post(address))),
        yield* local.send(browser, yes(Request.post(address)).pipe(Request.bearerToken(password))),
        yield* local.send(local.outside, yes(Request.post(address))),
      ];
      for (const { status } of refusals) expect([401, 403]).toContain(status);
      expect(yield* local.call(app, "count")).toMatch(notYet);
      expect(yield* local.questions).toHaveLength(1);

      yield* local.answerWith(true);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
      expect(yield* local.questions).toHaveLength(0);

      const removed = yield* local.add("Removed", plain);
      const [open] = yield* local.questions;
      expect(open).toMatchObject({ app: "Removed", command: plain });
      yield* local.send(local.agent, Request.delete(`/v1/apps/${removed.app}`));
      const late = yield* local.asPerson(
        yes(Request.post(`/api/local-commands/questions/${open?.id}`)),
      );
      expect(late.status, late.text).toBe(409);
    }),
  "keeps-running": () =>
    Effect.gen(function* () {
      const proxies = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];
      const proxy = "http://me:zebra-pass@proxy.example.com:3128";
      yield* withVariables(Object.fromEntries(proxies.map((name) => [name, proxy])));
      const local = yield* started;
      const { app } = yield* local.add("Counter", plain);
      expect(yield* local.found("count", "counter")).toMatch(notYet);
      yield* local.answerWith(true);
      expect(yield* local.found("count", "counter")).toContain("tools.counter.count");
      const first = /(\d+):1/u.exec(yield* local.call(app, "count"))?.[1];
      expect(first).toBeDefined();
      expect(yield* local.call(app, "count")).toContain(`${first}:2`);
      const both = yield* Effect.all([local.call(app, "slow"), local.call(app, "slow")], {
        concurrency: "unbounded",
      });
      expect(both.map((text) => /"text":"(\d)"/u.exec(text)?.[1]).toSorted()).toEqual(["3", "4"]);
      expect(yield* local.call(app, "crash")).toMatch(/stopped \(exit code 3\)/u);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
      expect(yield* local.call(app, "remove")).toContain("approval-required");
      const environment = yield* local.call(app, "environment");
      expect(environment).not.toMatch(/EXECUTOR_|VITEST/u);
      for (const name of proxies) expect(environment).toContain(`${name}=${proxy}`);
    }),
  "changed-asks-again": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const { app } = yield* local.add("Counter", plain);
      yield* local.answerWith(true);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
      yield* local.edit(app, (source) =>
        source.replace(JSON.stringify(server), `${JSON.stringify(server)}, "--other"`),
      );
      expect(yield* local.call(app, "count")).toMatch(notYet);
      expect(yield* local.questions).toMatchObject([
        { before: plain, command: { ...plain, args: [server, "--other"] } },
      ]);
      yield* local.answerWith(true);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
    }),
  "other-variable-asks-again": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const { app } = yield* local.add("Counter", plain);
      yield* local.answerWith(true);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
      yield* local.edit(app, (source) => source.replace('"env": {}', '"env": { "MODE": "other" }'));
      expect(yield* local.call(app, "count")).toMatch(notYet);
      expect(yield* local.questions).toMatchObject([
        { before: plain, command: { env: { MODE: "other" } } },
      ]);
    }),
  "other-program-asks-again": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const { app } = yield* local.add("Counter", plain);
      yield* local.answerWith(true);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
      yield* local.edit(app, (source) => source.replace(JSON.stringify(program), '"node"'));
      expect(yield* local.call(app, "count")).toMatch(notYet);
      expect(yield* local.questions).toMatchObject([
        { before: plain, command: { command: "node" } },
      ]);
    }),
  "other-folder-asks-again": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const cwd = local.host.dataDirectory;
      const { app } = yield* local.add("Counter", plain);
      yield* local.answerWith(true);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
      yield* local.edit(app, (source) =>
        source.replace('"args":', `"cwd": ${JSON.stringify(cwd)}, "args":`),
      );
      expect(yield* local.call(app, "count")).toMatch(notYet);
      expect(yield* local.questions).toMatchObject([{ before: plain, command: { cwd } }]);
    }),
  "other-app-asks": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const first = yield* local.add("First", plain);
      yield* local.answerWith(true);
      expect(yield* local.call(first.app, "count")).toMatch(/\d+:1/u);
      const second = yield* local.add("Second", plain);
      expect(second.next).toMatch(notYet);
      expect(yield* local.call(second.app, "count")).toMatch(notYet);
      expect(yield* local.questions).toMatchObject([
        { app: "Second", command: plain, refused: false },
      ]);
    }),
  "tools-never-answer": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const { started: ran, ...command } = commandWithTrace(local.host.dataDirectory);
      const { app } = yield* local.add("Traced", command);
      const [question] = yield* local.questions;
      expect(question).toMatchObject({ app: "Traced", refused: false });
      const input = { path: { question: question?.id }, body: { allow: true } };
      const names = ["executor.commandQuestions.answer", "executor.commandQuestions.list"];
      const requests = [`apr_${question?.id}`, `elc_${question?.id}`];
      for (const mode of [
        "elicitation_mode=automatic",
        "elicitation_mode=model",
        "elicitation_mode=native",
        "elicitation_mode=browser",
        "elicitation_mode=automatic&tool_mode=all-tools",
        "elicitation_mode=automatic&tool_mode=per-app",
        "elicitation_mode=automatic&tool_mode=optimized",
        "elicitation_mode=automatic&tool_mode=legacy",
      ]) {
        const mcp = yield* local.mcpIn(mode);
        const listed = yield* mcp.tools;
        expect(listed, mode).toContain('"tools"');
        expect(listed, mode).not.toMatch(/commandQuestion/iu);
        for (const name of names) {
          const path = `tools.${name}`;
          expect(yield* mcp.call("describe", { paths: [path] }), mode).toContain(
            `"structuredContent":{"items":[],"namespaces":[],"missing":[{"path":"${path}"`,
          );
          expect(yield* mcp.call("call", { calls: { path, input } }), mode).toContain(
            `"ok":false,"error":{"kind":"UnknownTool","message":"No tool at ${path}.`,
          );
          expect(
            yield* mcp.call("execute", { code: `return await ${path}(${JSON.stringify(input)});` }),
            mode,
          ).toContain(
            `"ok":false,"error":{"kind":"UnknownTool","message":"Unknown tool '${name}'."`,
          );
        }
        for (const requestId of requests)
          expect(
            yield* mcp.call("resume", { requestId, response: { action: "accept", content: {} } }),
            mode,
          ).toContain(
            mode === "elicitation_mode=native"
              ? "Tool 'resume' not found"
              : `"structuredContent":{"status":"unavailable","requestId":"${requestId}"`,
          );
        expect(
          yield* mcp.call("call", { calls: { path: "tools.traced.count", input: {} } }),
          mode,
        ).toMatch(notYet);
        expect(yield* local.questions, mode).toMatchObject([{ id: question?.id, refused: false }]);
      }
      expect(yield* local.call(app, "count")).toMatch(notYet);
      expect(ran()).toBe(false);
    }),
  "app-code-never-answers": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const { started: ran, ...command } = commandWithTrace(local.host.dataDirectory);
      const { app } = yield* local.add("Traced", command);
      const [question] = yield* local.questions;
      expect(question).toMatchObject({ app: "Traced", refused: false });
      const { version } = yield* decode(
        Release,
        (yield* local.send(local.agent, Request.get("/api/framework/release"))).text,
      );
      const deployed = yield* local.post("/v1/apps/deploy", {
        owner: "local",
        name: "Caller",
        files: [
          {
            path: "package.json",
            content: JSON.stringify({
              name: "caller",
              type: "module",
              dependencies: { apps: version },
            }),
          },
          { path: "index.ts", content: callerSource },
        ],
      });
      expect(deployed.status, deployed.text).toBe(200);
      const caller = (yield* decode(Deployed, deployed.text)).app.id;
      const { port } = new URL(local.host.baseUrl);
      const questions = "/api/local-commands/questions";
      const refused = 'seen 403 {\\"_tag\\":\\"PersonRequired\\"}';
      for (const [origin, read, answered] of [
        [`http://127.0.0.1:${port}`, refused, refused],
        [`http://localhost:${port}`, refused, refused],
        ["https://local-commands.executor.internal", "seen 405 ", "seen 400 "],
      ]) {
        const url = `${origin}${questions}`;
        expect(yield* local.call(caller, "request", { method: "GET", url }), url).toContain(
          `"value":"${read}"`,
        );
        expect(
          yield* local.call(caller, "request", { method: "POST", url: `${url}/${question?.id}` }),
          url,
        ).toContain(`"value":"${answered}"`);
      }
      expect(yield* local.questions).toMatchObject([{ id: question?.id, refused: false }]);
      expect(yield* local.call(app, "count")).toMatch(notYet);
      expect(ran()).toBe(false);
    }),
  "no-is-kept": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const { app } = yield* local.add("Counter", plain);
      yield* local.answerWith(false);
      expect(yield* local.call(app, "count")).toMatch(/refused this command.*won't ask/su);
      expect(yield* local.questions).toMatchObject([{ refused: true }]);
      yield* local.answerWith(true);
      expect(yield* local.call(app, "count")).toMatch(/\d+:1/u);
    }),
  "edited-record": () =>
    Effect.gen(function* () {
      const start = yield* localInstallation;
      const ids = yield* Effect.scoped(
        Effect.gen(function* () {
          const local = yield* startedWith(start);
          const kept = yield* local.add("Kept", plain);
          yield* local.answerWith(true);
          const edited = yield* local.add("Edited", { ...plain, args: [server, "--first"] });
          yield* local.answerWith(true);
          const moved = yield* local.add("Moved", plain);
          return {
            kept: kept.app,
            edited: edited.app,
            moved: moved.app,
            directory: local.host.dataDirectory,
          };
        }),
      );
      yield* rewriteCommandAnswers(ids.directory, (text) => {
        const answers = Schema.decodeUnknownSync(StoredAnswers)(text);
        const kept = answers[ids.kept];
        const edited = JSON.stringify(answers[ids.edited]);
        expect(edited).toContain("--first");
        return JSON.stringify({
          ...answers,
          [ids.edited]: Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(
            edited.replace("--first", "--second"),
          ),
          [ids.moved]: kept,
        });
      });
      const local = yield* startedWith(start);
      expect(yield* local.call(ids.kept, "count")).toMatch(/\d+:1/u);
      expect(yield* local.call(ids.edited, "count")).toMatch(notYet);
      expect(yield* local.call(ids.moved, "count")).toMatch(notYet);
    }),
  "secrets-named": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const secrets = { API_KEY: "zebra-variable-value", ARG_KEY: "zebra-argument-value" };
      const { app, secretsUrl } = yield* local.add("Secretive", {
        command: program,
        args: [server, ["--key=", { secret: "ARG_KEY" }]],
        env: { API_KEY: { secret: true } },
      });
      expect(secretsUrl).toContain("/account-connect/");
      const accountId = yield* local.connect(app, secrets);
      const source = yield* local.send(local.agent, Request.get(`/v1/apps/${app}/source`));
      const asked = yield* local.call(app, "secret", { accountId, input: {} });
      expect(asked).toMatch(notYet);
      const open = JSON.stringify(yield* local.questions);
      yield* local.answerWith(true);
      const answer = yield* local.call(app, "secret", { accountId, input: {} });
      expect(answer).toContain(
        `${secrets.API_KEY.length} ${"--key=".length + secrets.ARG_KEY.length}`,
      );
      for (const text of [source.text, asked, open, answer]) expect(text).not.toContain("zebra-");

      const { files } = yield* decode(Source, source.text);
      const loosened = yield* local.post("/v1/apps/deploy", {
        owner: "local",
        app,
        files: files.map(({ path, content }) => ({
          path,
          content: content
            .replace(/ {6}request: [\s\S]*?\n {6}\],\n/u, "")
            .replace("mcpRouter({ url,", "mcpRouter({ url: url + account.fields.API_KEY,"),
        })),
      });
      expect(loosened.status, loosened.text).toBe(200);
      const again = yield* local.connect(app, secrets);
      const written = yield* local.call(app, "secret", { accountId: again, input: {} });
      expect(written).toContain("can't be written into the command");
      expect(written + JSON.stringify(yield* local.questions)).not.toContain("zebra-");
    }),
  "open-secret": () =>
    Effect.gen(function* () {
      const local = yield* started;
      const key = "sk-zebra0123456789abcdef";
      const attempts = [
        { ...plain, args: [server, "--api-key", key] },
        { ...plain, args: [server, `--token=${key}`] },
        { ...plain, args: [server, "postgres://me:zebra-pass@db.example.com/main"] },
        { ...plain, env: { SERVICE_API_KEY: "zebra" } },
        { ...plain, args: [server, [`--api-key=${key}`]] },
      ];
      for (const command of attempts) {
        const { status, text } = yield* local.tryAdd("Leaky", command);
        expect(status, text).toBe(400);
        expect(text).toContain("looks like");
        expect(text).not.toContain("zebra");
      }
      const misnamed = yield* local.tryAdd("Leaky", {
        ...plain,
        env: { "MY-KEY": { secret: true } },
      });
      expect(misnamed.status, misnamed.text).toBe(400);
      expect(misnamed.text).toContain("is not a variable name");
      const listed = yield* local.send(local.agent, Request.get("/v1/apps?owner=local"));
      expect(listed.text).not.toContain("Leaky");
    }),
});
