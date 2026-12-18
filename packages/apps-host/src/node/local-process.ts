import { Effect, Schema } from "effect";
import { spawn } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";

const command = Schema.fromJsonString(
  Schema.Struct({
    command: Schema.NonEmptyString,
    args: Schema.Array(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    extendEnv: Schema.optionalKey(Schema.Boolean),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
);

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

export const localProcesses = Effect.gen(function* () {
  const active = new Map<string, { handle: Handler; close: () => void }>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const child of active.values()) child.close();
    }),
  );

  return async (request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url!, "http://process.internal").pathname;
    if (path !== "/spawn") {
      const child = active.get(path.split("/")[1] ?? "");
      if (!child) return void response.writeHead(404).end();
      child.handle(request, response);
      return;
    }
    const options = Schema.decodeUnknownSync(command)(await text(request));
    const grouped = process.platform !== "win32";
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.extendEnv ? { ...process.env, ...options.env } : options.env,
      detached: grouped,
      stdio: "pipe",
    });
    const id = crypto.randomUUID();
    const stdout = child.stdout.pipe(new PassThrough());
    const stderr = child.stderr.pipe(new PassThrough());
    const signal = (name: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        if (grouped) process.kill(-child.pid, name);
        else child.kill(name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    const close = () => {
      active.delete(id);
      if (child.exitCode === null && child.signalCode === null) signal("SIGKILL");
      child.stdin.destroy();
      stdout.destroy();
      stderr.destroy();
    };
    let attached = 0;
    const cleanup = () => {
      if (attached === 3 && response.writableEnded) active.delete(id);
    };
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") close();
    });
    response.once("close", () => {
      if (!response.writableEnded) close();
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      close();
      if (!response.headersSent) response.writeHead(400).end(error.code ?? "Spawn failed");
      else response.destroy(error);
    });
    child.once("spawn", () => {
      if (response.destroyed) return close();
      active.set(id, {
        close,
        handle(req, res) {
          const operation = new URL(req.url!, "http://process.internal").pathname.split("/")[2];
          if (operation === "kill") {
            const name = req.headers["x-signal"];
            if (typeof name !== "string" || !/^SIG[A-Z0-9]+$/.test(name))
              return void res.writeHead(400).end();
            if (child.exitCode === null && child.signalCode === null)
              signal(name as NodeJS.Signals);
            res.writeHead(204).end();
            return;
          }
          if (operation === "stdin") {
            req.pipe(child.stdin);
            req.once("end", () => res.writeHead(204).end());
          } else if (operation === "stdout" || operation === "stderr") {
            const stream = operation === "stdout" ? stdout : stderr;
            res.once("close", () => stream.resume());
            res.flushHeaders();
            stream.pipe(res);
          } else return void res.writeHead(404).end();
          attached++;
          cleanup();
        },
      });
      response.writeHead(200, { "x-process": id, "x-pid": String(child.pid) });
      response.write(" ");
    });
    child.once("exit", (code) => {
      if (grouped) signal("SIGKILL");
      response.end(String(code ?? -1));
      cleanup();
      if (active.has(id)) setTimeout(close, 10000).unref();
    });
  };
});
