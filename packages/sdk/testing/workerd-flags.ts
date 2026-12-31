import { Workerd, WorkerdLive } from "@alchemy.run/cloudflare-runtime/core/workerd/Workerd";
import { Effect, Layer, Logger } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { memoryFlags, withMemoryFlags } from "../src/implementation/workerd-flags.ts";

const config = {
  v8Flags: ["--print-flag-values"],
  services: [
    {
      name: "host",
      worker: {
        compatibilityDate: "2026-07-30",
        modules: [
          {
            name: "host.js",
            esModule: 'export default { fetch: () => new Response("served") };',
          },
        ],
      },
    },
  ],
  sockets: [{ name: "http", address: "127.0.0.1:0", http: {}, service: { name: "host" } }],
};

const givenByTheEnvironment = (flags: ReadonlyArray<string>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = process.env.ALCHEMY_WORKERD_V8_FLAGS;
      process.env.ALCHEMY_WORKERD_V8_FLAGS = flags.join(" ");
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        if (before === undefined) delete process.env.ALCHEMY_WORKERD_V8_FLAGS;
        else process.env.ALCHEMY_WORKERD_V8_FLAGS = before;
      }),
  );

export const startedWorkerd = (options: {
  readonly given?: ReadonlyArray<string>;
  readonly unknown?: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    yield* givenByTheEnvironment(options.given ?? []);
    const warnings: Array<string> = [];
    const printed: Array<string> = [];
    const workerd = yield* Workerd;
    const ports = yield* withMemoryFlags(
      workerd.serve(config, {}, { onOutput: (chunk) => void printed.push(chunk) }),
      [...memoryFlags, ...(options.unknown ?? [])],
    ).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ message, logLevel }) => {
            if (logLevel === "Warn") warnings.push(String(message));
          }),
        ]),
      ),
    );
    const served = yield* HttpClient.get(`http://127.0.0.1:${ports.http}/`).pipe(
      Effect.flatMap((response) => response.text),
    );
    return { served, warnings, flags: new Set(printed.join("").split("\n")) };
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(WorkerdLive, FetchHttpClient.layer)),
    TestClock.withLive,
  );
