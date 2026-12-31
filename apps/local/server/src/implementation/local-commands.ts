import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import {
  LocalCommandJson,
  localCommandAppHeader,
  localCommandRefusedHeader,
  localCommandSecretHeader,
  localCommandSecrets,
  localCommandsOrigin,
  type LocalCommand,
} from "@executor-js/sdk/core";
import { Effect, Option, Schema } from "effect";
import {
  CommandFailed,
  commandErrorCode,
  startCommand,
  type Answer,
  type CommandProcess,
  type RpcMessage,
} from "./command-process.ts";

export interface CommandUse {
  readonly app: string;
  readonly command: LocalCommand;
  readonly secrets: ReadonlyMap<string, string>;
}
export type CommandGate = (use: CommandUse) => Promise<{ readonly refused?: string }>;

export interface LocalCommandsOptions {
  readonly gate: CommandGate;
  readonly exists: (app: string) => Promise<boolean>;
  readonly notYet?: (app: string) => void;
  readonly path: () => Promise<string | undefined>;
  readonly version: string;
  readonly platform?: NodeJS.Platform;
  readonly host?: NodeJS.ProcessEnv;
  readonly idleMs?: number;
  readonly firstAnswerMs?: number;
}

const defaults = { idleMs: 5 * 60_000 };
const listingWaitMs = 5_000;
const callWaitMs = 25_000;
const removalMs = 60_000;

interface Kept {
  readonly app: string;
  readonly source: string;
  readonly process: CommandProcess;
  using: number;
  idle: NodeJS.Timeout | undefined;
}

class CommandNotYet extends CommandFailed {}

const Message = Schema.fromJsonString(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
    method: Schema.optionalKey(Schema.String),
    params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    result: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(
      Schema.Struct({
        code: Schema.Number,
        message: Schema.String,
        data: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  }),
);

const decodeMessage = Schema.decodeUnknownOption(Message);
const decodeCommand = Schema.decodeUnknownResult(LocalCommandJson);

const headerText = (value: string | ReadonlyArray<string> | undefined) =>
  typeof value === "string" ? Buffer.from(value, "latin1").toString("utf8") : undefined;

const used = (request: IncomingMessage): CommandUse => {
  const app = request.headers[localCommandAppHeader];
  if (typeof app !== "string" || app === "") throw new CommandFailed("No app asked for this.");
  if (request.headers[localCommandRefusedHeader] !== undefined)
    throw new CommandFailed(
      `A secret can't be written into the command. Name it there as { "secret": "NAME" } and send its value in its own header.`,
    );
  const url = new URL(request.url ?? "/", localCommandsOrigin);
  const decoded = decodeCommand(url.searchParams.get("command") ?? "");
  if (decoded._tag === "Failure")
    throw new CommandFailed(`This app's command can't be used: ${decoded.failure.message}`);
  const command = decoded.success;
  const secrets = new Map<string, string>();
  for (const name of localCommandSecrets(command)) {
    const value = headerText(request.headers[`${localCommandSecretHeader}${name.toLowerCase()}`]);
    if (value === undefined || value === "")
      throw new CommandFailed(
        `The secret ${name} has no value yet. Connect an account to this app to enter it.`,
      );
    secrets.set(name, value);
  }
  return { app, command, secrets };
};

const Asks = Schema.Struct({ capabilities: Schema.Struct({ elicitation: Schema.Unknown }) });
const asksPerson = Schema.is(Asks);
const waitFor = ({ method, params }: RpcMessage) =>
  method === "tools/list" || (method === "initialize" && !asksPerson(params))
    ? listingWaitMs
    : callWaitMs;

const identity = ({ app, command, secrets }: CommandUse) =>
  createHash("sha256")
    .update(JSON.stringify([app, command, [...secrets]]))
    .digest("hex");

const later = (ms: number, message: string) => {
  let timer: NodeJS.Timeout | undefined;
  const failed = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CommandNotYet(message)), ms);
  });
  failed.catch(() => undefined);
  return { failed, clear: () => clearTimeout(timer) };
};

export const makeLocalCommands = (options: LocalCommandsOptions) => {
  const { idleMs } = { ...defaults, ...options };
  const kept = new Map<string, Kept>();
  const stopping = new Set<Promise<void>>();
  const waiting = new Map<string, CommandUse>();
  const leaving = new Set<string>();
  let closed = false;

  const alive = (key: string) => {
    const entry = kept.get(key);
    return entry === undefined || entry.process.ended() ? undefined : entry;
  };

  const stop = (key: string, entry: Kept) => {
    if (kept.get(key) === entry) kept.delete(key);
    clearTimeout(entry.idle);
    const work = entry.process.stop();
    stopping.add(work);
    void work.finally(() => stopping.delete(work));
  };

  const stopApp = (app: string, evenBusy: boolean) => {
    for (const [key, entry] of kept)
      if (entry.app === app && (evenBusy || entry.using === 0)) stop(key, entry);
  };

  const removed = (app: string) => {
    waiting.delete(app);
    leaving.add(app);
    setTimeout(() => leaving.delete(app), removalMs).unref();
    stopApp(app, true);
  };

  const rest = (key: string, entry: Kept) => {
    if (entry.using > 0) return;
    clearTimeout(entry.idle);
    entry.idle = setTimeout(() => stop(key, entry), idleMs);
    entry.idle.unref();
  };

  const start = async (key: string, use: CommandUse): Promise<Kept> => {
    const path = await options.path();
    if (!(await options.exists(use.app))) throw new CommandFailed("This app was removed.");
    const existing = alive(key);
    if (existing !== undefined) return existing;
    if (closed) throw new CommandFailed("Executor is stopping.");
    if (leaving.has(use.app)) throw new CommandFailed("This app is being removed.");
    const source = JSON.stringify(use.command);
    for (const [other, entry] of kept)
      if (entry.app === use.app && entry.source !== source && entry.using === 0) stop(other, entry);
    const entry: Kept = {
      app: use.app,
      source,
      using: 0,
      idle: undefined,
      process: startCommand({
        ...use,
        path,
        platform: options.platform ?? process.platform,
        host: options.host ?? process.env,
        version: options.version,
        onEnd: () => {
          if (kept.get(key) === entry) kept.delete(key);
        },
      }),
    };
    if (!entry.process.ended()) {
      kept.set(key, entry);
      rest(key, entry);
    }
    return entry;
  };

  const withProcess = async (
    use: CommandUse,
    waitMs: number,
    work: (process: CommandProcess, first: unknown) => Promise<void>,
  ) => {
    const { refused } = await options.gate(use);
    if (refused !== undefined) {
      waiting.set(use.app, use);
      stopApp(use.app, false);
      throw new CommandNotYet(refused);
    }
    waiting.delete(use.app);
    const key = identity(use);
    const wait = later(
      options.firstAnswerMs ?? waitMs,
      `\`${use.command.command}\` is starting, and that goes on in the background. The first start may download the program and can take a minute or two. Nothing is wrong yet: try again now, each try waits a few seconds for it. Keep trying for two minutes before you report a problem.`,
    );
    try {
      const entry = await Promise.race([alive(key) ?? start(key, use), wait.failed]);
      clearTimeout(entry.idle);
      entry.using += 1;
      try {
        const first = await Promise.race([entry.process.initialized, wait.failed]);
        wait.clear();
        await work(entry.process, first);
      } finally {
        entry.using -= 1;
        rest(key, entry);
      }
    } finally {
      wait.clear();
    }
  };

  const answered = ({ app, command }: Pick<CommandUse, "app" | "command">, allow: boolean) => {
    if (!allow) return stopApp(app, true);
    const use =
      localCommandSecrets(command).length === 0
        ? { app, command, secrets: new Map<string, string>() }
        : waiting.get(app);
    if (use !== undefined)
      withProcess(use, callWaitMs, () => Promise.resolve()).catch(() => undefined);
  };

  const respond = async (
    message: RpcMessage,
    use: CommandUse,
    response: ServerResponse,
    signal: AbortSignal,
  ) => {
    const id = message.id;
    const method = message.method;
    if (method === undefined || id === undefined) {
      if (method === undefined)
        await withProcess(use, callWaitMs, async (process) => process.reply(message));
      return void response.writeHead(202).end();
    }
    const event = (sent: unknown) => {
      if (!response.headersSent)
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
        });
      response.write(`event: message\ndata: ${JSON.stringify(sent)}\n\n`);
    };
    await withProcess(use, waitFor(message), async (process, first) => {
      const answer: Answer =
        method === "initialize"
          ? { result: first }
          : await process.request(method, message.params, {
              signal,
              ...(method === "tools/call" ? { ask: event } : {}),
            });
      const sent = { jsonrpc: "2.0", id, ...answer };
      const changed = process.takeChange() && method === "tools/call";
      const news = { jsonrpc: "2.0", method: "notifications/tools/list_changed" };
      if (response.headersSent) {
        if (changed) event(news);
        event(sent);
        response.end();
      } else
        response
          .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify(changed ? [news, sent] : sent));
    });
  };

  const handler = async (request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== "POST") return void response.writeHead(405, { allow: "POST" }).end();
    const lifetime = new AbortController();
    response.once("close", () => lifetime.abort());
    const message = Option.getOrUndefined(decodeMessage(await text(request)));
    if (message === undefined) return void response.writeHead(400).end();
    try {
      await respond(message as RpcMessage, used(request), response, lifetime.signal);
    } catch (error) {
      const app = request.headers[localCommandAppHeader];
      if (error instanceof CommandNotYet && typeof app === "string") options.notYet?.(app);
      const failure = {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: {
          code: commandErrorCode,
          message:
            error instanceof CommandFailed
              ? error.message
              : "Executor could not run this app's command.",
        },
      };
      if (response.headersSent)
        response.end(`event: message\ndata: ${JSON.stringify(failure)}\n\n`);
      else
        response
          .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
          .end(JSON.stringify(failure));
    }
  };

  const close = async () => {
    closed = true;
    for (const [key, entry] of kept) stop(key, entry);
    await Promise.all(stopping);
  };

  return { handler, answered, removed, close, running: () => kept.size };
};

export const localCommands = (options: LocalCommandsOptions) =>
  Effect.acquireRelease(
    Effect.sync(() => makeLocalCommands(options)),
    ({ close }) => Effect.promise(close),
  );
