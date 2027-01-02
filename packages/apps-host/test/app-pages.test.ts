import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  AppHostFailed,
  AppHostUnanswered,
  NOT_RUN_HEADER,
  PlatformStopped,
  type PlatformStopReport,
  platformStopOfTag,
  platformStops,
} from "../src/contracts/host-api.ts";
import { secret, unfinished, withListsHost, type ListsHost } from "../testing/undeclared-lists.ts";
import declarations from "./app-pages.verifies.ts";

const uri = "ui://open";
const contents = [{ uri, mimeType: "text/html;profile=mcp-app", text: `<p>${secret}</p>` }];
const answered = { jsonrpc: "2.0", id: 1, result: { contents } };
const events = `: keep-alive\n\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message" })}\n\ndata: ${JSON.stringify(answered)}\n\n`;

const encode = (text: string) => new TextEncoder().encode(text);
const json = { "content-type": "application/json" };

const stopAsSent = ({ tag, message }: PlatformStopReport) =>
  new PlatformStopped(platformStopOfTag(tag, message) ?? platformStops.restarted());

const answers = {
  "a plain page": [() => Response.json(answered), { contents }],
  "a streamed page": [
    () => new Response(events, { headers: { "content-type": "text/event-stream" } }),
    { contents },
  ],
  "a page with an empty error beside it": [
    () => Response.json({ ...answered, error: {} }),
    { contents },
  ],
  "an error": [
    () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "It failed" } }),
    { missing: "app-error" },
  ],
  "its own not found": [
    () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32602, message: "Resource not found", data: { uri } },
      }),
    { missing: "not-found" },
  ],
  "an error about another address": [
    () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32602, message: "Invalid", data: { uri: "ui://other" } },
      }),
    { missing: "app-error" },
  ],
  "an app that was removed": [
    () =>
      new Response("This app was removed.", { status: 404, headers: { [NOT_RUN_HEADER]: "1" } }),
    { missing: "not-found" },
  ],
  "a stop at the app's own limit": [
    () => {
      throw new PlatformStopped(platformStops.cpu(1_000));
    },
    { missing: "unreachable" },
  ],
  "a stop the platform didn't explain": [
    () => {
      throw stopAsSent(platformStops.platform(3, "CPU", "Exceeded its limits"));
    },
    { missing: "unreachable" },
  ],
  "no first response in time": [
    () => {
      throw new PlatformStopped(platformStops.firstResponse("No response in time."));
    },
    { missing: "timed-out" },
  ],
  "something else": [
    () => new Response("The app could not start", { status: 503 }),
    { missing: "unreadable" },
  ],
  "a result without a page": [
    () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
    { missing: "unreadable" },
  ],
  "an answer somebody began to read": [
    async () => {
      const [begun, rest] = [encode("{"), encode(JSON.stringify(answered))];
      const answer = new Response(
        new ReadableStream({
          start: (controller) => {
            controller.enqueue(begun);
            controller.enqueue(rest);
            controller.close();
          },
        }),
        { headers: json },
      );
      const reader = answer.body?.getReader();
      await reader?.read();
      reader?.releaseLock();
      return answer;
    },
    { missing: "unreachable" },
  ],
  "no connection": [
    () => {
      throw new Error("socket hang up");
    },
    { missing: "unreachable" },
  ],
} as const;

const hostFailures = {
  "no answer from the host": new AppHostUnanswered("The app host did not answer this call."),
  "a failure inside the host": new AppHostFailed("The app host failed the call."),
  "a call the host could not record": new PlatformStopped(platformStops.notRecorded("full")),
  "a restarted host": new PlatformStopped(platformStops.restarted()),
  "a host the platform reset": stopAsSent(platformStops.platform(3, "CPU", "Object reset")),
};

const pageApp = (host: ListsHost, name = "Pages", page = uri) =>
  Effect.gen(function* () {
    const app = yield* host.install(name);
    yield* app.deploy({ tools: ["open"], prompts: true, resources: true });
    yield* app.declarePage(page);
    const backend = host.as("ann");
    const native = yield* Effect.fromNullishOr(backend.nativeApps);
    const slug = (yield* native.served).find((served) => served.app === app.app)?.slug ?? "";
    return { app, backend, native, slug, read: native.readPage({ slug, uri: page }) };
  });

tests(declarations, {
  "each-answer-is-measured": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const { app, backend, native, slug, read } = yield* pageApp(host);
          const body = JSON.stringify(answered);
          yield* app.answerWith(async () => new Response(body, { headers: json }));
          const reads: Readonly<
            Record<"page" | "resource" | "prompt" | "list", Effect.Effect<unknown, unknown>>
          > = {
            page: read,
            resource: native.readResource({ slug, uri }),
            prompt: native.getPrompt({ slug, name: "greeting" }),
            list: host.list(backend, "resources/list"),
          };
          for (const [kind, work] of Object.entries(reads))
            expect(yield* host.measuredDuring(work)).toEqual([
              {
                "executor.app.answer.kind": kind,
                "executor.app.answer.bytes": encode(body).byteLength,
              },
            ]);

          const start = encode(body.slice(0, 50));
          for (const [ending, kind] of [
            ["breaks", "page"],
            ["hangs", "resource"],
          ] as const) {
            const { source, reached } = unfinished(start, ending);
            yield* app.answerWith(async () => new Response(source, { headers: json }));
            const measured = yield* host.measuredDuring(
              Effect.exit(host.sixMinutesLater(reads[kind], { after: reached })),
            );
            expect(measured).toEqual([
              { "executor.app.answer.kind": kind, "executor.app.answer.bytes": 50 },
            ]);
          }

          yield* app.answerWith(() => Promise.reject(new Error(`socket hang up: ${secret}`)));
          expect(yield* host.measuredDuring(read)).toEqual([
            { "executor.app.answer.kind": "page" },
          ]);
        }),
      ),
    { runs: 1 },
  ),
  "each-failure-has-its-name": property(
    {},
    () =>
      withListsHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.install("Pages");
          yield* app.deploy({ tools: ["open"] });
          const backend = host.as("ann");
          const native = yield* Effect.fromNullishOr(backend.nativeApps);
          const slug = (yield* native.served).find((served) => served.app === app.app)?.slug ?? "";
          const read = native.readPage({ slug, uri });

          expect(yield* read).toEqual({ missing: "not-found" });
          expect(yield* native.readPage({ slug: "nowhere", uri })).toEqual({
            missing: "not-found",
          });
          yield* app.declarePage(uri);
          for (const [name, [answer, expected]] of Object.entries(answers)) {
            yield* app.answerWith(async () => answer());
            expect({ name, read: yield* read }).toEqual({ name, read: expected });
          }

          const abroad = yield* pageApp(host, "Abroad", "ui://東京");
          yield* abroad.app.answerWith(async () => Response.json(answered));
          expect(yield* abroad.read).toEqual({ contents });

          for (const [name, failure] of Object.entries(hostFailures)) {
            yield* app.answerWith(() => Promise.reject(failure));
            const failed = yield* Effect.exit(read);
            expect({ name, failed: failed._tag }).toEqual({ name, failed: "Failure" });
          }
          yield* app.answerWith(async () => Response.json(answered));
          const unserved = yield* Effect.exit(host.withoutAppsHost(read));
          expect(unserved._tag).toBe("Failure");
          expect(yield* read).toEqual({ contents });

          let give: (answer: Response) => void = () => {};
          yield* app.answerWith(() => new Promise<Response>((resolve) => (give = resolve)));
          const late = host.sixMinutesLater(read, {
            meanwhile: () => give(Response.json(answered)),
          });
          expect(yield* late).toEqual({ contents });

          yield* host.loseDeployments;
          expect((yield* Effect.exit(read))._tag).toBe("Failure");
        }),
      ),
    { runs: 1 },
  ),
});
