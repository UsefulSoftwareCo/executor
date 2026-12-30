import { Effect, Redacted, Stream } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { ChildProcess } from "effect/process";
import { expect, it } from "@effect/vitest";
import type { HostProcess } from "../src/contract.ts";
import * as Process from "../src/internal/process.ts";

const pendingExit = () => {
  let resolve!: (code: number) => void;
  const promise = new Promise<number>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const command = ChildProcess.make("node", ["server.mjs"]);

it.live("keeps stdin open for MCP discovery and calls, then closes it for a clean exit", () =>
  Effect.gen(function* () {
    const methods: Array<string> = [];
    const signals: Array<string | undefined> = [];
    let exited = false;
    const host: HostProcess = {
      async spawn({ stdin }) {
        if (stdin === undefined) throw new Error("No stdin");
        const exit = pendingExit();
        const stdout = stdin.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              const { id, method, params } = JSON.parse(new TextDecoder().decode(chunk));
              methods.push(method);
              if (id === undefined) return;
              const result =
                method === "initialize"
                  ? {
                      protocolVersion: params.protocolVersion,
                      capabilities: { tools: {} },
                      serverInfo: { name: "echo", version: "1" },
                    }
                  : method === "tools/list"
                    ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
                    : { content: [{ type: "text", text: params.arguments.text }] };
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"),
              );
            },
            flush() {
              exited = true;
              exit.resolve(0);
            },
          }),
        );
        return {
          ok: true,
          value: {
            pid: 42,
            stdout,
            stderr: new ReadableStream({ start: (controller) => controller.close() }),
            exitCode: () => exit.promise,
            async kill(signal) {
              signals.push(signal);
              exit.resolve(1);
            },
          },
        };
      },
    };
    const replies = yield* Effect.gen(function* () {
      const client = yield* McpClient.McpClient;
      const [tool] = yield* client.listTools();
      if (tool === undefined) throw new Error("Missing echo tool");
      return yield* Effect.forEach(["one", "two"], (text) =>
        client.callTool({ tool, arguments: { text } }),
      );
    }).pipe(
      Effect.provide(
        McpClient.layerStdio({
          name: "test",
          version: "1",
          command,
          protocol: McpProtocol.v2025_11_25,
          timeout: "2 seconds",
        }),
      ),
      Effect.provide(Process.layer({ process: host })),
    );
    expect(replies.map((reply) => reply.content)).toEqual([
      [{ type: "text", text: "one" }],
      [{ type: "text", text: "two" }],
    ]);
    expect(methods).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call",
      "tools/call",
    ]);
    expect(exited).toBe(true);
    expect(signals).toEqual([]);
  }),
);

it.live("forwards command options and escalates on scope close if the child ignores SIGTERM", () =>
  Effect.gen(function* () {
    const events: Array<string | undefined> = [];
    const exit = pendingExit();
    let waits = 0;
    const host: HostProcess = {
      async spawn(request) {
        expect(request).toMatchObject({
          command: "node",
          args: ["server.mjs", "one argument"],
          cwd: "/tmp",
          env: { TOKEN: "secret" },
          extendEnv: true,
        });
        if (request.stdin === undefined) throw new Error("No stdin");
        void request.stdin.getReader().closed.then(() => events.push("EOF"));
        return {
          ok: true,
          value: {
            pid: 42,
            stdout: new ReadableStream(),
            stderr: new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("diagnostic"));
                controller.close();
              },
            }),
            exitCode() {
              waits++;
              return exit.promise;
            },
            async kill(signal) {
              events.push(signal);
              if (signal === "SIGKILL") exit.resolve(137);
            },
          },
        };
      },
    };
    const child = yield* Effect.gen(function* () {
      const child = yield* ChildProcess.make(
        "node",
        ["server.mjs", Redacted.make("one argument")],
        {
          cwd: "/tmp",
          env: { TOKEN: Redacted.make("secret") },
          extendEnv: true,
          forceKillAfter: 1,
        },
      );
      expect(child.pid).toBe(42);
      expect(yield* child.isRunning).toBe(true);
      expect(yield* child.stderr.pipe(Stream.decodeText(), Stream.mkString)).toBe("diagnostic");
      return child;
    }).pipe(Effect.scoped, Effect.provide(Process.layer({ process: host })));
    expect(events).toEqual(["EOF", "SIGTERM", "SIGKILL"]);
    expect(yield* child.exitCode).toBe(137);
    expect(yield* child.isRunning).toBe(false);
    expect(waits).toBe(1);
  }),
);

it.live("reports missing or refused process access as a platform error", () =>
  Effect.gen(function* () {
    const error = (capabilities: Parameters<typeof Process.layer>[0]) =>
      command.pipe(Effect.scoped, Effect.provide(Process.layer(capabilities)), Effect.flip);
    expect((yield* error(undefined)).message).toContain("unavailable");
    expect((yield* error({})).message).toContain("unavailable");
    const missing = yield* error({
      get process(): never {
        throw new TypeError('The RPC receiver does not implement the method "process".');
      },
    });
    expect(missing.message).toContain("unavailable");
    const denied = yield* error({
      process: {
        spawn: async () => ({
          ok: false,
          error: { reason: "PermissionDenied", message: "blocked" },
        }),
      },
    });
    expect(denied.reason).toMatchObject({ _tag: "PermissionDenied", description: "blocked" });
  }),
);

it.live("rejects a shell command before requesting process access", () =>
  Effect.gen(function* () {
    const error = yield* ChildProcess.make("echo hello", { shell: true }).pipe(
      Effect.scoped,
      Effect.provide(Process.layer(undefined)),
      Effect.flip,
    );
    expect(error.reason._tag).toBe("BadArgument");
    expect(error.message).toContain("direct commands");
  }),
);
