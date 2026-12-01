import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createServer } from "node:net";
import { websocketExchange } from "../support/websocket-exchange.ts";

const worker = `
export class EmulatorDurableObject { fetch() { return new Response("unused"); } }
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/_emulate/services")
      return Response.json({ services: [{ id: "github" }, { id: "google" }] });
    if (url.pathname === "/redirect")
      return new Response(null, { status: 302, headers: { location: "https://app.example.test/callback?code=1" } });
    if (url.pathname === "/stream") {
      let sent = 0;
      return new Response(new ReadableStream({
        async pull(controller) {
          if (sent === 3) return controller.close();
          sent += 1;
          await new Promise((resolve) => setTimeout(resolve, 50));
          controller.enqueue(new TextEncoder().encode("data: " + sent + "\\n\\n"));
        },
      }), { headers: { "content-type": "text/event-stream" } });
    }
    if (url.pathname === "/ws") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      // Binary frames reach a Worker as a Blob, as in the emulator, which reads them first.
      server.addEventListener("message", async (event) =>
        server.send(typeof event.data === "string" ? event.data : await event.data.arrayBuffer()),
      );
      server.addEventListener("close", (event) => server.close(event.code, event.reason));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/refuse")
      return Response.json({ error: "request_too_large" }, { status: 413 });
    if (url.pathname === "/cookies") {
      const headers = new Headers();
      headers.append("set-cookie", "a=1; Path=/; Secure");
      headers.append("set-cookie", "b=2; Path=/; Secure");
      return new Response("cookies", { headers });
    }
    return Response.json({
      url: request.url,
      method: request.method,
      header: request.headers.get("x-probe"),
      body: request.method === "GET" ? null : await request.text(),
    });
  },
};
`;

const freePort = Effect.callback<number>((resume) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as { port: number };
    server.close(() => resume(Effect.succeed(port)));
  });
});

const call = (
  port: number,
  host: string,
  path: string,
  ca: string | undefined,
  init: { readonly method?: string; readonly body?: string } = {},
) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* processes.spawn(
      ChildProcess.make(
        "curl",
        [
          "-sS",
          "-i",
          "--resolve",
          `${host}:${port}:127.0.0.1`,
          ...(ca === undefined ? [] : ["--cacert", ca]),
          "-H",
          "x-probe: kept",
          "-X",
          init.method ?? "GET",
          ...(init.body === undefined ? [] : ["--data-binary", init.body]),
          `https://${host}:${port}${path}`,
        ],
        { stderr: "pipe" },
      ),
    );
    const [out, err, exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(Stream.decodeText(), Stream.mkString),
        child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    // external: curl asks for an interim `100 Continue` before a large body; it is not the answer.
    const [head = "", ...rest] = out
      .replace(/^(HTTP\/[\d.]+ 100[^\r]*\r\n(?:[^\r]+\r\n)*\r\n)+/u, "")
      .split("\r\n\r\n");
    const [statusLine = "", ...lines] = head.split("\r\n");
    const headers = lines.map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()] as const;
    });
    return {
      exitCode,
      error: err,
      status: Number(statusLine.split(" ")[1] ?? 0),
      header: (name: string) => headers.filter(([key]) => key === name).map(([, value]) => value),
      text: rest.join("\r\n\r\n"),
    };
  }).pipe(Effect.scoped);

const served = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const state = yield* fs.makeTempDirectoryScoped({ prefix: "emulators-server-" });
  yield* fs.writeFileString(`${state}/worker.js`, worker);
  const openssl = (args: ReadonlyArray<string>) =>
    processes.string(ChildProcess.make("openssl", args, { stderr: "pipe" }));
  yield* openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-keyout",
    `${state}/ca.key`,
    "-out",
    `${state}/ca.pem`,
    "-subj",
    "/CN=emulators-server test CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
  ]);
  yield* openssl([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    `${state}/leaf.key`,
    "-out",
    `${state}/leaf.csr`,
    "-subj",
    "/CN=emulators.dev",
  ]);
  yield* fs.writeFileString(
    `${state}/leaf.ext`,
    "subjectAltName=DNS:emulators.dev,DNS:*.emulators.dev\nextendedKeyUsage=serverAuth\n",
  );
  yield* openssl([
    "x509",
    "-req",
    "-in",
    `${state}/leaf.csr`,
    "-CA",
    `${state}/ca.pem`,
    "-CAkey",
    `${state}/ca.key`,
    "-CAcreateserial",
    "-days",
    "1",
    "-extfile",
    `${state}/leaf.ext`,
    "-out",
    `${state}/leaf.pem`,
  ]);
  const port = yield* freePort;
  yield* processes.spawn(
    ChildProcess.make("node", ["scripts/ci/emulators-server.ts", `${state}/worker.js`, state], {
      env: { EMULATORS_PORT: String(port) },
      extendEnv: true,
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  for (let attempt = 0; attempt < 200; attempt++) {
    const services = `${state}/services`;
    if ((yield* fs.exists(services)) && (yield* fs.readFileString(services)).length > 0) break;
    yield* Effect.sleep("100 millis");
  }
  return { port, state, ca: `${state}/ca.pem` };
});

layer(NodeServices.layer, { excludeTestServices: true })("emulators.dev on the runner", (it) => {
  it.effect(
    "the Worker sees each request's own host, path, method, headers and body, and the service hosts are listed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { port, state, ca } = yield* served;
        expect(yield* fs.readFileString(`${state}/services`)).toBe("github\ngoogle\n");
        const read = yield* call(port, "github.emulators.dev", "/_emulate/manifest?x=1", ca);
        expect(read.status, read.error).toBe(200);
        expect(JSON.parse(read.text)).toEqual({
          url: `https://github.emulators.dev:${port}/_emulate/manifest?x=1`,
          method: "GET",
          header: "kept",
          body: null,
        });
        const sent = yield* call(port, "emulators.dev", "/google/instance-1/token", ca, {
          method: "POST",
          body: "grant_type=authorization_code&code=1",
        });
        expect(JSON.parse(sent.text)).toEqual({
          url: `https://emulators.dev:${port}/google/instance-1/token`,
          method: "POST",
          header: "kept",
          body: "grant_type=authorization_code&code=1",
        });
      }).pipe(Effect.scoped),
  );

  it.effect("a redirect reaches the client unfollowed, and every cookie with it", () =>
    Effect.gen(function* () {
      const { port, ca } = yield* served;
      const redirect = yield* call(port, "google.emulators.dev", "/redirect", ca);
      expect(redirect.status, redirect.error).toBe(302);
      expect(redirect.header("location")).toEqual(["https://app.example.test/callback?code=1"]);
      const cookies = yield* call(port, "google.emulators.dev", "/cookies", ca);
      expect(cookies.header("set-cookie")).toEqual(["a=1; Path=/; Secure", "b=2; Path=/; Secure"]);
    }).pipe(Effect.scoped),
  );

  it.effect("a streamed body reaches the client whole, as the MCP emulator streams events", () =>
    Effect.gen(function* () {
      const { port, ca } = yield* served;
      const streamed = yield* call(port, "mcp.emulators.dev", "/stream", ca);
      expect(streamed.exitCode, streamed.error).toBe(0);
      expect(streamed.header("content-type")).toEqual(["text/event-stream"]);
      expect(streamed.text).toBe("data: 1\n\ndata: 2\n\ndata: 3\n\n");
    }).pipe(Effect.scoped),
  );

  it.effect("the bundle step lists the Worker's service hosts for the hosts file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "emulators-services-" });
      yield* fs.writeFileString(`${directory}/worker.js`, worker);
      const exitCode = yield* processes.exitCode(
        ChildProcess.make("node", [
          "scripts/ci/emulators-server.ts",
          "--services",
          `${directory}/worker.js`,
          `${directory}/services`,
        ]),
      );
      expect(exitCode).toBe(0);
      expect(yield* fs.readFileString(`${directory}/services`)).toBe("github\ngoogle\n");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "the bundle step fails, writing nothing, when the Worker's catalog does not answer",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "emulators-services-" });
        yield* fs.writeFileString(
          `${directory}/worker.js`,
          `export class EmulatorDurableObject { fetch() { return new Response("unused"); } }
export default { fetch() { return Response.json({ error: "unavailable" }, { status: 503 }); } };`,
        );
        const exitCode = yield* processes.exitCode(
          ChildProcess.make(
            "node",
            [
              "scripts/ci/emulators-server.ts",
              "--services",
              `${directory}/worker.js`,
              `${directory}/services`,
            ],
            { stdout: "ignore", stderr: "ignore" },
          ),
        );
        expect(exitCode).not.toBe(0);
        expect(yield* fs.exists(`${directory}/services`)).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a WebSocket upgrade reaches the Worker and frames go both ways until the client closes",
    () =>
      Effect.gen(function* () {
        const { port, ca } = yield* served;
        const fs = yield* FileSystem.FileSystem;
        const result = yield* websocketExchange(`wss://127.0.0.1:${port}/ws`, {
          ca: yield* fs.readFileString(ca),
          host: "openai.emulators.dev",
          frames: ["one", new TextEncoder().encode("two")],
        });
        expect(result).toEqual({ received: ["one", "two"], code: 1000, error: null });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "the Worker's answer to a body it does not read reaches the client, as a 413 over its limit does",
    () =>
      Effect.gen(function* () {
        const { port, ca } = yield* served;
        const fs = yield* FileSystem.FileSystem;
        const large = yield* fs.makeTempFileScoped({ prefix: "emulators-body-" });
        yield* fs.writeFileString(large, "x".repeat(2 * 1024 * 1024));
        const refused = yield* call(port, "openai.emulators.dev", "/refuse", ca, {
          method: "POST",
          body: `@${large}`,
        });
        expect(refused.status, refused.error).toBe(413);
        expect(JSON.parse(refused.text)).toEqual({ error: "request_too_large" });
      }).pipe(Effect.scoped),
  );

  it.effect("a client that does not trust the job's CA is refused", () =>
    Effect.gen(function* () {
      const { port } = yield* served;
      const refused = yield* call(port, "github.emulators.dev", "/", undefined);
      expect(refused.exitCode).toBe(60);
      expect(refused.status).toBe(0);
    }).pipe(Effect.scoped),
  );
});
