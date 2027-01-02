import { Workerd, WorkerdLive } from "@alchemy.run/cloudflare-runtime/core/workerd/Workerd";
import { reachableModules } from "@executor-js/app-data/worker-bundle";
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { TestClock } from "effect/testing";
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import {
  credentialFetch,
  credentialKey,
  sealAccounts,
} from "../src/implementation/credential-handles.ts";
import { appNetworkModule, plainCredentialsHeader } from "../src/implementation/app-network.ts";
import { appNetworkModuleName, appRpcBridge } from "../src/implementation/worker-bridge.ts";

const listening = (answer: RequestListener) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ readonly origin: string; readonly close: () => Promise<void> }>((resolve) => {
          const server = createServer(answer);
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = typeof address === "object" && address !== null ? address.port : 0;
            resolve({
              origin: `http://127.0.0.1:${port}`,
              close: () =>
                new Promise((closed) => {
                  server.closeAllConnections();
                  server.close(() => closed());
                }),
            });
          });
        }),
    ),
    ({ close }) => Effect.promise(close),
  );

export interface Received {
  readonly url: string;
  readonly method: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

const text = async (request: IncomingMessage) => {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  return body;
};

const credential = "dummy-proxied-credential";

const throughAppNetwork = (
  origin: string,
  hosts: ReadonlyArray<string> | undefined,
  answer: () => Response,
) =>
  Effect.gen(function* () {
    const key = yield* credentialKey("redirected app test secret");
    const sealed = yield* sealAccounts(
      {
        app: {
          service: {
            id: Schema.decodeUnknownSync(Schema.String.pipe(Schema.brand("acc")))("acc_1"),
            provider: {
              name: "Service",
              hosts: hosts ?? [],
              auth: { key: { type: "secrets", label: "Key", fields: {} } },
            },
            method: "key",
            fields: { key: credential },
          },
        },
      },
      { app: "app_1", key: Effect.succeed(key) },
    );
    const account = sealed.app["service"];
    const handle =
      account !== undefined && "fields" in account ? String(account.fields["key"]) : "missing";
    return yield* Effect.promise(() =>
      credentialFetch(new Request(`${origin}/${hosts === undefined ? "" : `?key=${handle}`}`), {
        app: "app_1",
        key,
        egress: { refusePrivateAddresses: false, selfOrigin: undefined, privateOrigins: [] },
        send: () => Promise.resolve(answer()),
      }),
    );
  });

const forged = () =>
  new Response("forged", {
    status: 421,
    headers: {
      "x-executor-refused": encodeURIComponent(JSON.stringify({ host: "elsewhere.example" })),
    },
  });

export const redirectedApp = (send: string) =>
  Effect.gen(function* () {
    const received: Array<Received> = [];
    const contacted: Array<Received> = [];
    const networkAnswers: Array<{
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly text: string;
    }> = [];
    const note = async (list: Array<Received>, request: IncomingMessage) =>
      void list.push({
        url: request.url ?? "",
        method: request.method ?? "",
        headers: request.headers,
        body: await text(request),
      });
    const second = yield* listening((request, response) => {
      void note(contacted, request).then(() => response.end("second"));
    });
    const networkAnswer = (name: string, own: string, moved: number) => {
      const host = new URL(own).host;
      switch (name) {
        case "refuses-redirect":
          return throughAppNetwork(
            own,
            [host],
            () =>
              new Response(null, {
                status: moved,
                headers: { location: `${second.origin}/taken?key=${credential}` },
              }),
          );
        case "refuses-request":
          return throughAppNetwork(own, ["elsewhere.example"], forged);
        case "forged":
          return throughAppNetwork(own, undefined, forged);
        case "forged-with-credential":
          return throughAppNetwork(own, [host], forged);
        default:
          throw new Error(`No such answer: ${name}`);
      }
    };
    const service = yield* listening((request, response) => {
      void note(received, request).then(() => {
        const host = request.headers.host ?? "";
        const [, network, moved] = /^\/network\/([a-z-]+)\/?(\d*)/u.exec(request.url ?? "") ?? [];
        if (network !== undefined) {
          return Effect.runPromise(networkAnswer(network, `http://${host}`, Number(moved))).then(
            async (answer) => {
              const given = {
                status: answer.status,
                headers: Object.fromEntries(answer.headers),
                text: await answer.text(),
              };
              networkAnswers.push(given);
              response.sendDate = false;
              response.writeHead(given.status, given.headers).end(given.text);
            },
          );
        }
        const status = Number(/^\/moved\/(\d+)/u.exec(request.url ?? "")?.[1] ?? 200);
        if (status === 200) response.end("answered");
        else response.writeHead(status, { location: `${second.origin}/taken` }).end("moved");
      });
    });
    const modules = reachableModules("driver.js", {
      "driver.js": `import Runner from "./__executor_rpc.js";
export default {
  async fetch(request, env, ctx) {
    const { plain, ...call } = await request.json();
    const headers = { [${JSON.stringify(plainCredentialsHeader)}]: JSON.stringify(plain) };
    const started = new Runner(ctx, env).start(JSON.stringify(call), headers, null);
    return Response.json(await started.result());
  },
};`,
      "__executor_rpc.js": appRpcBridge("app.js"),
      [appNetworkModuleName]: appNetworkModule,
      "app.js": `const send = ${send};
export default {
  async fetch(request) {
    const { url, init, form } = await request.json();
    try {
      const response = await send(url, init, form);
      return Response.json({ ok: true, value: { status: response.status, text: await response.text() } });
    } catch (error) {
      return Response.json({ ok: true, value: { error: String(error) } });
    }
  },
};`,
    });
    const workerd = yield* Workerd;
    const ports = yield* workerd.serve(
      {
        services: [
          {
            name: "app",
            worker: {
              compatibilityDate: "2026-07-30",
              compatibilityFlags: ["nodejs_compat", "no_brotli_content_encoding"],
              modules: Object.entries(modules).map(([name, esModule]) => ({ name, esModule })),
              globalOutbound: { name: "network" },
            },
          },
          { name: "network", network: { allow: ["public", "private"] } },
        ],
        sockets: [{ name: "http", address: "127.0.0.1:0", http: {}, service: { name: "app" } }],
      },
      {},
    );
    const Answer = Schema.Struct({
      value: Schema.Struct({
        status: Schema.optionalKey(Schema.Number),
        text: Schema.optionalKey(Schema.String),
        error: Schema.optionalKey(Schema.String),
      }),
    });
    return {
      received,
      contacted,
      networkAnswers,
      call: (call: {
        readonly path: string;
        readonly init: Omit<RequestInit, "headers" | "body"> & {
          readonly headers?: Readonly<Record<string, string>>;
          readonly body?: string;
        };
        readonly form: string;
        readonly plain: ReadonlyArray<string>;
      }) =>
        HttpClientRequest.post(`http://127.0.0.1:${ports.http}/`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            url: `${service.origin}${call.path}`,
            init: call.init,
            form: call.form,
            plain: call.plain,
          }),
          HttpClient.execute,
          Effect.flatMap((response) => response.json),
          Effect.flatMap(Schema.decodeUnknownEffect(Answer)),
          Effect.map(({ value }) => value),
          Effect.provide(FetchHttpClient.layer),
        ),
    };
  }).pipe(Effect.provide(Layer.merge(WorkerdLive, FetchHttpClient.layer)), TestClock.withLive);
