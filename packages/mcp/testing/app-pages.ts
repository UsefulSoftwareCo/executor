import { StorageError } from "@executor-js/sdk/core";
import { Cause, Effect, ErrorReporter, Tracer } from "effect";
import type { NativePageRead } from "../src/contracts/backend.ts";
import { defaultToolMode } from "../src/contracts/tool-mode.ts";
import { notesSession } from "./notes-session.ts";

export const page = "ui://notes/ui%3A%2F%2Fopen";

export const readsOfPage = Effect.fn(function* (protocol: string) {
  const unused = Effect.die("not used by this test");
  let answer: Effect.Effect<NativePageRead, Error> = unused;
  const session = yield* notesSession(
    {
      callTool: () => unused,
      resumeInvocation: () => unused,
      nativeApps: {
        declared: Effect.succeed([
          {
            app: "app_notes",
            slug: "notes",
            version: "1",
            tools: [
              {
                name: "open",
                description: "Shows the page",
                inputSchema: { type: "object" },
                readOnly: true,
                ui: { resourceUri: "ui://open" },
              },
            ],
          },
        ]),
        visible: Effect.succeed(new Set(["notes.open"])),
        readPage: () => Effect.suspend(() => answer),
        served: Effect.succeed([]),
        resources: Effect.succeed([]),
        resourceTemplates: Effect.succeed([]),
        prompts: Effect.succeed([]),
        readResource: () => unused,
        getPrompt: () => unused,
        complete: () => unused,
      },
    },
    "model",
    {},
    defaultToolMode,
    protocol,
  );
  return (given: NativePageRead | "storage fails", uri = page) =>
    Effect.gen(function* () {
      const broken = new StorageError();
      answer = given === "storage fails" ? Effect.fail(broken) : Effect.succeed(given);
      const spans: Array<Tracer.NativeSpan> = [];
      const reported: Array<unknown> = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      });
      const reporter = ErrorReporter.make(({ cause }) => void reported.push(Cause.squash(cause)));
      const text = yield* session
        .read(uri)
        .pipe(Effect.withTracer(tracer), Effect.provide(ErrorReporter.layer([reporter])));
      return {
        text,
        reportedStorage: reported.includes(broken),
        missing: spans.flatMap(({ attributes }) =>
          attributes.has("executor.app.page.missing")
            ? [attributes.get("executor.app.page.missing")]
            : [],
        ),
      };
    });
});
