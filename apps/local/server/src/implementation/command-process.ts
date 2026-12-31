import {
  spawn as nativeSpawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { Schema } from "effect";
import spawn from "cross-spawn";
import type { LocalCommand, LocalCommandArgument } from "@executor-js/sdk/core";
import { commandEnvironment } from "@executor-js/utils/command-environment";

type Id = string | number;
export interface RpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}
export interface RpcMessage {
  readonly jsonrpc: "2.0";
  readonly id?: Id;
  readonly method?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly result?: unknown;
  readonly error?: RpcError;
}
export type Answer = Pick<RpcMessage, "result" | "error">;

export class CommandFailed extends Error {
  override readonly name = "CommandFailed";
}

interface Call {
  readonly settle: (answer: Answer) => void;
  readonly ask: ((message: RpcMessage) => void) | undefined;
}

export interface CommandProcess {
  readonly initialized: Promise<unknown>;
  readonly ended: () => boolean;
  readonly busy: () => boolean;
  readonly takeChange: () => boolean;
  readonly request: (
    method: string,
    params: RpcMessage["params"],
    options: { readonly signal: AbortSignal; readonly ask?: (message: RpcMessage) => void },
  ) => Promise<Answer>;
  readonly reply: (message: RpcMessage) => void;
  readonly stop: () => Promise<void>;
}

export const commandErrorCode = -32050;

const proxies = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].flatMap((name) => [
  name,
  name.toLowerCase(),
]);
const lineLimit = 64 * 1024 * 1024;
const errorTail = 4_000;
const grace = 1_000;
const hiddenFrom = 4;

const installs: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
  [["npx", "npm", "node"], "It comes with Node.js: install that from https://nodejs.org"],
  [["uvx", "uv"], "It comes with uv: install that from https://docs.astral.sh/uv"],
  [["bunx", "bun"], "It comes with Bun: install that from https://bun.sh"],
  [["docker"], "It comes with Docker: install that from https://docs.docker.com/get-docker"],
  [["python", "python3", "pipx"], "It comes with Python: install that from https://www.python.org"],
];

export const notFound = (command: string) => {
  const name = command.toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
  const known = installs.find(([names]) => names.includes(name))?.[1];
  return `\`${command}\` was not found on this computer. ${
    known ?? "Check the spelling, install it, or give the full path to the program"
  }, then try again.`;
};

const argumentText = (argument: LocalCommandArgument, secrets: ReadonlyMap<string, string>) =>
  typeof argument === "string"
    ? argument
    : argument
        .map((piece) => (typeof piece === "string" ? piece : (secrets.get(piece.secret) ?? "")))
        .join("");

const folder = (cwd: string | undefined) => {
  if (cwd === undefined) return homedir();
  if (!isAbsolute(cwd))
    throw new CommandFailed(`The working folder ${cwd} must be a full path, not a relative one.`);
  if (statSync(cwd, { throwIfNoEntry: false })?.isDirectory() !== true)
    throw new CommandFailed(`The working folder ${cwd} does not exist.`);
  return cwd;
};

const parseForWindows = (
  spawn as unknown as {
    readonly _parse: (
      command: string,
      args: ReadonlyArray<string>,
      options: SpawnOptions,
    ) => { readonly options: SpawnOptions };
  }
)._parse;

const refuseSplitArguments = (
  command: string,
  args: ReadonlyArray<string>,
  place: SpawnOptions,
) => {
  const split = args.findIndex((argument) => /["\r\n]/u.test(argument));
  if (split >= 0 && parseForWindows(command, args, place).options.windowsVerbatimArguments === true)
    throw new CommandFailed(
      `Argument ${split + 1} contains a quotation mark or a line break. On Windows, \`${command}\` is a script, and Windows could run a part of that argument as another command. Pass the value in a variable, or start the program itself, such as node with the path of its script.`,
    );
};

const hiding = (secrets: ReadonlyMap<string, string>) => {
  const forms = [...secrets]
    .filter(([, value]) => value.length >= hiddenFrom)
    .map(([name, value]) => [value, `<secret ${name}>`] as const)
    .toSorted(([a], [b]) => b.length - a.length);
  const text = (given: string) =>
    forms.reduce((current, [form, shown]) => current.split(form).join(shown), given);
  const deep = (value: unknown): unknown =>
    typeof value === "string"
      ? text(value)
      : Array.isArray(value)
        ? value.map(deep)
        : typeof value === "object" && value !== null
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), deep(item)]))
          : value;
  return { text, value: forms.length === 0 ? (value: unknown) => value : deep };
};

const isMessage = (value: unknown): value is RpcMessage =>
  typeof value === "object" && value !== null && "jsonrpc" in value && value.jsonrpc === "2.0";

const parsed = (line: string, hidden: (value: unknown) => unknown): RpcMessage | undefined => {
  try {
    const value = hidden(JSON.parse(line));
    return isMessage(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const ErrorAnswer = Schema.Struct({
  code: Schema.Number,
  message: Schema.String,
  data: Schema.optionalKey(Schema.Unknown),
});
const isErrorAnswer = Schema.is(ErrorAnswer);
const answerOf = ({
  result,
  error,
}: {
  readonly result?: unknown;
  readonly error?: unknown;
}): Answer =>
  error === undefined
    ? { result: result ?? {} }
    : {
        error: isErrorAnswer(error)
          ? error
          : {
              code: commandErrorCode,
              message: "The server answered with an error it did not describe.",
            },
      };

const settled = (work: Promise<unknown>, ms: number) =>
  new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void work.finally(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });

export const startCommand = (options: {
  readonly command: LocalCommand;
  readonly secrets: ReadonlyMap<string, string>;
  readonly path: string | undefined;
  readonly platform: NodeJS.Platform;
  readonly host: NodeJS.ProcessEnv;
  readonly version: string;
  readonly onEnd: () => void;
}): CommandProcess => {
  const { command, secrets, platform } = options;
  const grouped = platform !== "win32";
  const hide = hiding(secrets);
  const args = command.args.map((argument) => argumentText(argument, secrets));
  const place = {
    cwd: folder(command.cwd),
    env: commandEnvironment({
      platform,
      host: options.path === undefined ? options.host : { ...options.host, PATH: options.path },
      allowed: proxies,
      own: Object.fromEntries(
        Object.entries(command.env).map(([name, value]) => [
          name,
          typeof value === "string" ? value : (secrets.get(name) ?? ""),
        ]),
      ),
    }),
  };
  if (platform === "win32") refuseSplitArguments(command.command, args, place);
  const child = spawn(command.command, args, {
    ...place,
    detached: grouped,
    stdio: "pipe",
    windowsHide: true,
  }) as ChildProcessWithoutNullStreams;

  const calls = new Map<Id, Call>();
  const questions = new Map<string, Id>();
  let sequence = 0;
  let over: CommandFailed | undefined;
  let exited = false;
  let changed = false;
  let complaints = "";

  const signal = (name: NodeJS.Signals) => {
    if (child.pid === undefined) return;
    try {
      if (grouped) process.kill(-child.pid, name);
      else child.kill(name);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "ESRCH" && code !== "EPERM") throw error;
    }
  };
  const forceTree = () => {
    if (grouped || child.pid === undefined) return signal("SIGKILL");
    nativeSpawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    }).once("error", () => signal("SIGKILL"));
  };
  const end = (failure: CommandFailed) => {
    if (over !== undefined) return;
    over = failure;
    for (const call of calls.values())
      call.settle({ error: { code: commandErrorCode, message: failure.message } });
    calls.clear();
    questions.clear();
    options.onEnd();
  };
  const send = (message: RpcMessage) => {
    if (over === undefined && child.stdin.writable)
      child.stdin.write(`${JSON.stringify(message)}\n`);
  };

  const receive = (message: RpcMessage) => {
    if (message.method === undefined) {
      if (message.id === undefined) return;
      const call = calls.get(message.id);
      calls.delete(message.id);
      call?.settle(answerOf(message));
      return;
    }
    if (message.id === undefined) {
      if (message.method === "notifications/tools/list_changed") changed = true;
      return;
    }
    if (message.method === "ping") return send({ jsonrpc: "2.0", id: message.id, result: {} });
    const [asking, ...others] = [...calls.values()].filter((call) => call.ask !== undefined);
    if (message.method !== "elicitation/create" || asking?.ask === undefined || others.length > 0)
      return send({
        jsonrpc: "2.0",
        id: message.id,
        error:
          message.method === "elicitation/create"
            ? {
                code: -32603,
                message:
                  "Executor can't tell which of several running calls this question belongs to.",
              }
            : { code: -32601, message: `Executor does not support ${message.method}.` },
      });
    const question = `executor-question-${++sequence}`;
    questions.set(question, message.id);
    asking.ask({ ...message, id: question });
  };

  let buffered: string[] = [];
  let size = 0;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    const lines = chunk.split("\n");
    const last = lines.pop() ?? "";
    for (const line of lines) {
      const message = parsed(buffered.join("") + line, hide.value);
      buffered = [];
      size = 0;
      if (message !== undefined) receive(message);
    }
    buffered.push(last);
    size += last.length;
    if (size > lineLimit) {
      end(new CommandFailed(`\`${command.command}\` sent an answer that is too large.`));
      forceTree();
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    complaints = (complaints + chunk).slice(-2 * errorTail);
  });
  child.stdin.on("error", () => undefined);
  child.once("error", (error: NodeJS.ErrnoException) =>
    end(
      new CommandFailed(
        error.code === "ENOENT"
          ? notFound(command.command)
          : error.code === "EACCES"
            ? `\`${command.command}\` may not be run. Check that it is a program and that you may run it.`
            : `\`${command.command}\` could not be started (${error.code ?? "unknown error"}).`,
      ),
    ),
  );
  child.once("exit", (code, name) => {
    exited = true;
    if (grouped) signal("SIGKILL");
    setTimeout(() => {
      const said = hide.text(complaints).trim().slice(-errorTail);
      const how = name === null ? `exit code ${code ?? "unknown"}` : `signal ${name}`;
      end(
        new CommandFailed(
          `\`${command.command}\` stopped (${how}). Executor starts it again for the next call. A call that was running may have done part of its work.${said === "" ? "" : ` Its last output: ${said}`}`,
        ),
      );
    }, 20);
  });

  const request: CommandProcess["request"] = (method, params, { signal: aborted, ask }) =>
    new Promise((resolve) => {
      if (over !== undefined)
        return resolve({ error: { code: commandErrorCode, message: over.message } });
      const id = ++sequence;
      const settle = (answer: Answer) => {
        aborted.removeEventListener("abort", abandon);
        resolve(answer);
      };
      const abandon = () => {
        if (!calls.delete(id)) return;
        send({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: id, reason: "The caller stopped waiting" },
        });
        settle({ error: { code: commandErrorCode, message: "The call was cancelled." } });
      };
      calls.set(id, { settle, ask });
      send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
      if (aborted.aborted) abandon();
      else aborted.addEventListener("abort", abandon, { once: true });
    });

  const initialized = request(
    "initialize",
    {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: { elicitation: { form: {} } },
      clientInfo: { name: "executor", version: options.version },
    },
    { signal: new AbortController().signal },
  ).then((answer) => {
    if (answer.error !== undefined) {
      if (over === undefined) {
        end(
          new CommandFailed(
            `\`${command.command}\` refused to start a session: ${answer.error.message}`,
          ),
        );
        forceTree();
      }
      throw over ?? new CommandFailed(answer.error.message);
    }
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return answer.result;
  });
  initialized.catch(() => undefined);

  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
      const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.stdin.end();
      if (await settled(gone, grace)) return;
      if (grouped) {
        signal("SIGTERM");
        if (await settled(gone, grace)) return;
      }
      forceTree();
      await settled(gone, grace);
    })());

  return {
    initialized,
    ended: () => exited || over !== undefined || stopping !== undefined,
    busy: () => calls.size > 0,
    takeChange: () => {
      const was = changed;
      changed = false;
      return was;
    },
    request,
    reply: (message) => {
      const question = typeof message.id === "string" ? questions.get(message.id) : undefined;
      if (question === undefined) return;
      questions.delete(String(message.id));
      send({ ...message, id: question });
    },
    stop,
  };
};
