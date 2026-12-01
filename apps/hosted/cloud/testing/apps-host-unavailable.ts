import { makeAppsHost } from "@executor-js/apps-host/portable";
import { AppHostUnavailable } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { cloudAppsHostSend } from "../src/infrastructure/cloud-apps-host.ts";

const cloudflareErrorPage = `<!DOCTYPE html><html><head><title>Worker threw exception | example.com | Cloudflare</title></head><body><h1>Error 1101</h1><p>Worker threw exception</p></body></html>`;

const failures = {
  throws: async (): Promise<Response> => {
    throw new Error("Network connection lost.");
  },
  html500: async () =>
    new Response(cloudflareErrorPage, { status: 500, headers: { "content-type": "text/html" } }),
  notJson: async () => new Response("<html>ok</html>", { status: 200 }),
};

const unusedStore = {} as never;
const reached: Array<string> = [];

const attempt = (mode: keyof typeof failures, which: "builder" | "host") =>
  Effect.gen(function* () {
    const failing = {
      fetch: (request: Request) => (
        reached.push(`${which}:${new URL(request.url).pathname}`),
        failures[mode]()
      ),
    };
    const answering = { fetch: async () => new Response("{}", { status: 200 }) };
    const send = cloudAppsHostSend({
      APPS_HOST: which === "host" ? failing : answering,
      APPS_BUILDER: which === "builder" ? failing : answering,
      STORE: unusedStore,
      AUTH: "secret",
    } as never);
    const host = makeAppsHost(
      { origin: "http://apps-host.internal", secret: "secret", send, socket: () => unusedStore },
      {
        builds: unusedStore,
        vendor: unusedStore,
        files: { handle: () => Effect.die("unused"), removeApp: () => Effect.void },
      },
    );
    const outcome = yield* Effect.flip(
      which === "builder"
        ? host.build({ "index.ts": "export default {}" }, "org_test")
        : host.remove("app_test"),
    );
    const answered = new AppHostUnavailable({ reason: outcome.message });
    return {
      tag: outcome._tag,
      mentions: outcome.message.slice(0, 160),
      answered: answered._tag,
      retryable: answered.retryable,
    };
  });

const results = await Effect.runPromise(
  Effect.all({
    builderThrows: attempt("throws", "builder"),
    builderHtml500: attempt("html500", "builder"),
    builderNotJson: attempt("notJson", "builder"),
    hostThrows: attempt("throws", "host"),
    hostHtml500: attempt("html500", "host"),
    hostNotJson: attempt("notJson", "host"),
  }),
);
const status = (AppHostUnavailable as unknown as { ast: { annotations?: Record<string, unknown> } })
  .ast.annotations?.httpApiStatus;
console.log(JSON.stringify({ results, reached, status }));
