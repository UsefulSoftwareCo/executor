import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { type Cause, Deferred, Effect, Exit, Queue, Ref, Scope, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import {
  JourneyStepFailed,
  journeyDefaults,
  type McpCall,
  type StdioAgent,
  type StdioAgentResult,
} from "../contracts/journey.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";
import { callLines, structured } from "./agent.ts";
import type { Normaliser } from "./normalise.ts";

const encoder = new TextEncoder();

const failed = (command: string, detail: string) =>
  new JourneyStepFailed({ surface: "cli", step: command, detail });

export const stdioAgent = (options: {
  readonly command: string;
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly scope: Scope.Closeable;
  readonly normaliser: Normaliser;
  readonly mask: (text: string) => string;
  readonly record: (lines: ReadonlyArray<string>) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const { child, command } = options;
    const within = `${scaled(journeyDefaults.stepWithinSeconds)} seconds` as const;
    const withinText = scaledText(journeyDefaults.stepWithinSeconds);
    const outbound = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const stderr = yield* Ref.make("");
    const exited = yield* Deferred.make<number>();
    const lines: Array<string> = [
      `$ ${command}`,
      "(an MCP client speaks to it over its standard input and output)",
    ];
    const reader = new ReadBuffer();
    let recorded = false;
    const transport: Transport = {
      start: () => Promise.resolve(),
      send: (message: JSONRPCMessage) => {
        Queue.offerUnsafe(outbound, encoder.encode(serializeMessage(message)));
        return Promise.resolve();
      },
      close: () => Effect.runPromise(Queue.end(outbound)).then(() => undefined),
    };
    yield* Stream.fromQueue(outbound).pipe(
      Stream.run(child.stdin),
      Effect.ignore,
      Effect.forkIn(options.scope),
    );
    yield* child.stdout.pipe(
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          reader.append(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          for (let message = reader.readMessage(); message !== null; message = reader.readMessage())
            transport.onmessage?.(message);
        }),
      ),
      Effect.ignore,
      Effect.ensuring(Effect.sync(() => transport.onclose?.())),
      Effect.forkIn(options.scope),
    );
    yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.runForEach((text) => Ref.update(stderr, (all) => all + text)),
      Effect.ignore,
      Effect.forkIn(options.scope),
    );
    yield* child.exitCode.pipe(
      Effect.flatMap((code) => Deferred.succeed(exited, Number(code))),
      Effect.catchCause(() => Deferred.succeed(exited, -1)),
      Effect.forkIn(options.scope),
    );

    const client = new Client({ name: "executor-journey", version: "0.0.0" });
    const step = <A>(name: string, run: () => Promise<A>) =>
      Effect.tryPromise({
        try: run,
        catch: (error) =>
          failed(`${command}: ${name}`, error instanceof Error ? error.message : String(error)),
      }).pipe(
        Effect.raceFirst(
          Deferred.await(exited).pipe(
            Effect.flatMap((code) =>
              Effect.fail(failed(`${command}: ${name}`, `the command exited with ${code}`)),
            ),
          ),
        ),
        Effect.timeoutOrElse({
          duration: within,
          orElse: () =>
            Effect.fail(failed(`${command}: ${name}`, `no answer within ${withinText}`)),
        }),
      );

    const connected = yield* step("initialize", () => client.connect(transport)).pipe(
      Effect.as(true),
      Effect.catchTag("JourneyStepFailed", (failure) =>
        Deferred.await(exited).pipe(
          Effect.as(false),
          Effect.timeoutOrElse({ duration: within, orElse: () => Effect.fail(failure) }),
        ),
      ),
    );
    lines.push(
      "→ initialize",
      connected
        ? `← ${options.normaliser.text(JSON.stringify(client.getServerVersion() ?? {}))}`
        : "← no answer: the server ended before it initialized",
      "",
    );

    const tools = step("tools/list", () => client.listTools()).pipe(
      Effect.map((listed) => listed.tools.map((tool) => tool.name)),
      Effect.tap((names) =>
        Effect.sync(() => lines.push("→ tools/list", `← ${names.join(", ")}`, "")),
      ),
    );
    const call = (tool: string, input: Record<string, unknown>) =>
      step(`tools/call ${tool}`, () => client.callTool({ name: tool, arguments: input })).pipe(
        Effect.map((result): McpCall => ({
          tool,
          input,
          elicitations: [],
          isError: result.isError === true,
          result: options.normaliser.value(structured(result)),
          raw: structured(result),
        })),
        Effect.tap((made) =>
          Effect.sync(() => lines.push(...callLines(made, undefined, options.normaliser))),
        ),
      );

    const close: Effect.Effect<StdioAgentResult, JourneyStepFailed> = Effect.gen(function* () {
      yield* Queue.end(outbound);
      const exitCode = yield* Deferred.await(exited).pipe(
        Effect.timeoutOrElse({
          duration: within,
          orElse: () =>
            Effect.fail(
              failed(command, `did not exit within ${withinText} after its input closed`),
            ),
        }),
      );
      const shownStderr = options.mask(yield* Ref.get(stderr));
      lines.push(
        "(the client closes its end of standard input)",
        ...(shownStderr.length === 0
          ? []
          : [
              "stderr:",
              ...shownStderr
                .replace(/\n$/u, "")
                .split("\n")
                .map((line) => `  ${line}`),
            ]),
        `exit ${exitCode}`,
        "",
      );
      recorded = true;
      yield* options.record(lines);
      yield* Scope.close(options.scope, Exit.void);
      return { connected, exitCode, stderr: shownStderr };
    });

    yield* Scope.addFinalizer(
      options.scope,
      Effect.gen(function* () {
        if (recorded) return;
        recorded = true;
        const shownStderr = options.mask(yield* Ref.get(stderr));
        const ended = yield* Deferred.isDone(exited);
        const exitCode = ended ? yield* Deferred.await(exited) : undefined;
        lines.push(
          "(the journey ended before the client closed this command)",
          ...(shownStderr.length === 0
            ? []
            : [
                "stderr:",
                ...shownStderr
                  .replace(/\n$/u, "")
                  .split("\n")
                  .map((line) => `  ${line}`),
              ]),
          exitCode === undefined ? "(still running)" : `exit ${exitCode}`,
          "",
        );
        yield* options.record(lines);
      }),
    );
    yield* Scope.addFinalizer(
      options.scope,
      Effect.promise(() => client.close()).pipe(Effect.ignore),
    );
    return {
      connected,
      instructions: client.getInstructions(),
      tools,
      call,
      close,
    } satisfies StdioAgent;
  });
