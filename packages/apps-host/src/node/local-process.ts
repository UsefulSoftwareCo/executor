import {
  commandEnvironment,
  commandVariablesSetting,
  heldBackVariables,
  leftOutProxies,
} from "@executor-js/utils/command-environment";
import { Effect, Schema } from "effect";
import { spawn } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";

const command = Schema.fromJsonString(
  Schema.Struct({
    app: Schema.String,
    command: Schema.NonEmptyString,
    args: Schema.Array(Schema.String),
    cwd: Schema.optionalKey(Schema.String),
    extendEnv: Schema.optionalKey(Schema.Boolean),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
);

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

interface Started {
  readonly app: string;
  readonly at: number;
  readonly named: string;
  readonly passed: ReadonlyArray<string>;
  readonly ended: Promise<void>;
  said: string;
}

const keptCommands = 100;
const keptText = 16_384;
const endsWithinMs = 500;
const namedVariables = 5;
const longestName = 100;

const listed = (names: ReadonlyArray<string>) =>
  names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;

const allowing = (
  named: ReadonlyArray<string>,
  proxies: ReadonlyArray<string>,
  allowed: ReadonlyArray<string>,
) => {
  const names = [...named, ...proxies];
  const them = names.length === 1 ? "it" : "them";
  const how =
    allowed.length === 0
      ? `set ${commandVariablesSetting} to ${names.join(",")}, for the background server with \`executor service set env ${commandVariablesSetting} ${names.join(",")}\``
      : `add ${them} to the names in ${commandVariablesSetting}`;
  const why =
    proxies.length === 0
      ? ""
      : ` ${listed(proxies)} ${proxies.length === 1 ? "holds a proxy address" : "hold proxy addresses"} with a login.`;
  return `Executor did not pass ${listed(names)} to the command this app started.${why} If the command needs ${them}, the app can set ${them} in the command's \`env\`, or the person who runs Executor can allow ${them}: ${how}, then start Executor again.`;
};

export const localProcesses = Effect.fnUntraced(function* (options: {
  readonly allowed: ReadonlyArray<string>;
  readonly path?: (() => Promise<string | undefined>) | undefined;
}) {
  const { allowed } = options;
  const active = new Map<string, { handle: Handler; close: () => void }>();
  const started: Array<Started> = [];
  let stopped = false;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      stopped = true;
      for (const child of active.values()) child.close();
    }),
  );

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url!, "http://process.internal").pathname;
    if (path !== "/spawn") {
      const child = active.get(path.split("/")[1] ?? "");
      if (!child) return void response.writeHead(404).end();
      child.handle(request, response);
      return;
    }
    const asked = Schema.decodeUnknownSync(command)(await text(request));
    const grouped = process.platform !== "win32";
    const inherits = asked.extendEnv === true || asked.env === undefined;
    const programs =
      inherits && asked.env?.["PATH"] === undefined ? await options.path?.() : undefined;
    if (stopped || response.destroyed) return void response.destroy();
    const environment = inherits
      ? commandEnvironment({
          platform: process.platform,
          host: programs === undefined ? process.env : { ...process.env, PATH: programs },
          own: asked.env ?? {},
          allowed,
        })
      : asked.env;
    const child = spawn(asked.command, asked.args, {
      cwd: asked.cwd,
      env: environment,
      detached: grouped,
      stdio: "pipe",
    });
    const id = crypto.randomUUID();
    const stdout = child.stdout.pipe(new PassThrough());
    const stderr = child.stderr.pipe(new PassThrough());
    if (inherits && environment !== undefined) {
      const command: Started = {
        app: asked.app,
        at: Date.now(),
        named: asked.args.join("\n"),
        passed: Object.keys(environment),
        ended: new Promise((resolve) => {
          child.once("close", () => resolve());
          child.once("error", () => resolve());
        }),
        said: "",
      };
      child.stderr.on("data", (chunk: Buffer) => {
        command.said = (command.said + chunk.toString("utf8")).slice(-keptText);
      });
      started.push(command);
      if (started.length > keptCommands) started.shift();
    }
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
  const hint = (app: string, since: number, said: string) =>
    Effect.gen(function* () {
      const commands = started.filter((command) => command.app === app && command.at >= since);
      if (commands.length === 0) return undefined;
      yield* Effect.promise(() => Promise.all(commands.map((command) => command.ended))).pipe(
        Effect.timeoutOption(endsWithinMs),
      );
      const system = { platform: process.platform, host: process.env };
      const proxies = new Set(
        commands.flatMap((command) => leftOutProxies({ ...system, passed: command.passed })),
      );
      const names = new Set(
        commands
          .flatMap((command) =>
            heldBackVariables({
              ...system,
              passed: [...command.passed, ...proxies],
              text: `${command.named}\n${command.said}\n${said}`,
            }),
          )
          .filter((name) => name.length <= longestName),
      );
      return names.size + proxies.size === 0
        ? undefined
        : allowing([...names].slice(0, namedVariables), [...proxies], allowed);
    });
  return { handle, hint };
});
