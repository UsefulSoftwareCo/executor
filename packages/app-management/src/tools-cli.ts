import {
  Config,
  Console,
  Effect,
  FileSystem,
  Option,
  Redacted,
  References,
  Schema,
  Stdio,
  Stream,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { McpWhoami } from "@executor-js/mcp-auth/grants";
import { hostedExecutorOrigin } from "@executor-js/sdk/contracts";
import { McpCommandFailed, ToolInputInvalid } from "./client-error.ts";
import {
  approvalFloor,
  executor1Flags,
  scopeUnused,
  withoutEffect,
} from "./implementation/executor-1-flags.ts";
import {
  hostFlag,
  profileFlag,
  requiredHost,
  targetFlags,
  toolsTarget,
  type LocalServer,
  type TargetFlags,
} from "./implementation/hosts.ts";
import { headerEnvSetting } from "./contracts/header-env.ts";
import {
  hostHeaders,
  listProfiles,
  logout,
  ProfileName,
  switchProfile,
  toolsLogin,
} from "./implementation/node-auth.ts";
import { saveContentFiles } from "./implementation/tool-files.ts";

const toolsClient = Effect.promise(() => import("./implementation/tools-client.ts"));
const approvalFloors = Effect.promise(() => import("./implementation/approval-floor.ts"));
const pausedCalls = Effect.promise(() => import("./implementation/paused-calls.ts"));

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

const readInput = (file: string) =>
  file === "-"
    ? Effect.flatMap(Stdio.Stdio, (stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString))
    : Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(file));

const textFrom = (inline: Option.Option<string>, file: Option.Option<string>, names: string) =>
  Effect.gen(function* () {
    if (Option.isSome(inline) && Option.isSome(file))
      return yield* new ToolInputInvalid({ message: `Pass only one of ${names}.` });
    if (Option.isSome(inline)) return inline;
    if (Option.isSome(file)) return Option.some(yield* readInput(file.value));
    return Option.none<string>();
  });

const jsonFrom = (
  inline: Option.Option<string>,
  file: Option.Option<string>,
  names: string,
  what: string,
) =>
  textFrom(inline, file, names).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeedNone,
        onSome: (text) =>
          decodeJson(text).pipe(
            Effect.map(Option.some),
            Effect.mapError(() => new ToolInputInvalid({ message: `${what} is not valid JSON.` })),
          ),
      }),
    ),
  );

const fileFlag = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

const prints = "Prints the result as JSON";
const pauses = `${prints}, with the path of each image, audio or file it holds, written to a new temporary directory unless --files names one. A paused call prints its pending request, with an approvalUrl when the host gives one; continue it with executor resume`;

const filesFlag = fileFlag(
  "files",
  "Write images, audio and files the result holds into this directory instead of a new temporary one",
);

export const toolCommands = <E, R>(
  platform: string,
  localServer?: Effect.Effect<LocalServer, E, R>,
) => {
  const run = (
    host: TargetFlags,
    tool: string,
    input: Record<string, unknown>,
    options: { readonly resumed?: string; readonly files?: Option.Option<string> } = {},
  ) =>
    Effect.gen(function* () {
      const target = yield* toolsTarget(host, localServer, { fresh: false });
      const { callTool, printJson } = yield* toolsClient;
      const { pausedSession, recordPause } = yield* pausedCalls;
      const { resumed, files = Option.none() } = options;
      const key = target.sessionKey ?? target.host;
      const session = resumed === undefined ? Option.none() : yield* pausedSession(key, resumed);
      const result = yield* callTool(target, tool, input, Option.getOrUndefined(session));
      yield* recordPause(key, result.value, result.session, resumed);
      yield* printJson(yield* saveContentFiles(result.value, result.content, files));
    });
  const loginHost = Flag.String("host").pipe(
    Flag.withDescription(
      `Executor origin to sign in to. Defaults to EXECUTOR_HOST, then hosted Executor, ${hostedExecutorOrigin}`,
    ),
    Flag.withFallbackConfig(Config.String("EXECUTOR_HOST")),
    Flag.withDefault(hostedExecutorOrigin),
  );
  return [
    Command.make("login", {
      host: loginHost,
      profile: profileFlag.pipe(
        Flag.withDescription(
          "Profile to save and activate. Defaults to EXECUTOR_PROFILE, then default. Signing in again replaces only this profile.",
        ),
      ),
    }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        "Sign in to a host, with a code approved in any browser. The tool commands, executor mcp and executor apps all use this sign-in. Choose which apps it reaches and how approvals are answered on the approval page; creating, changing and deploying apps needs All apps. Later commands use this host by default",
      ),
      Command.withExamples([
        { command: "executor login", description: "Sign in to hosted Executor" },
        {
          command: "executor login --profile work",
          description: "Save a second sign-in on this host",
        },
        {
          command: "executor login --host https://executor.example.com",
          description: "Sign in to a self-hosted Executor",
        },
        {
          command:
            "executor login --host https://executor.example.com --header-env CF-Access-Client-Id=CF_ACCESS_CLIENT_ID --header-env CF-Access-Client-Secret=CF_ACCESS_CLIENT_SECRET",
          description:
            "Sign in to a self-hosted Executor behind Cloudflare Access; later commands send both headers from those variables",
        },
      ]),
      Command.withHandler(({ host, profile }) =>
        Effect.gen(function* () {
          const name = Option.getOrElse(profile, () => "default");
          const session = yield* toolsLogin(host, platform, name);
          const destination = name === "default" ? host : `${host} (profile ${name})`;
          const { describeAccess, whoami } = yield* toolsClient;
          const target = {
            host,
            url: session.resource,
            token: Effect.succeed(Redacted.make(session.accessToken)),
            headers: yield* hostHeaders(host),
            local: false,
          };
          const known = yield* whoami(target).pipe(
            Effect.map(Option.some),
            Effect.catchTag("WhoamiUnavailable", () => Effect.succeedNone),
          );
          yield* Option.match(known, {
            onNone: () => Console.log(`Connected to ${destination}.`),
            onSome: ({ organization, access, mode }) =>
              Console.log(
                `Connected to ${destination}${organization === null ? "" : ` as @${organization.slug}`}: ${describeAccess(access)}, approvals in ${mode} mode.`,
              ),
          });
        }),
      ),
    ),
    Command.make("profiles", { host: hostFlag }).pipe(
      Command.withDescription(
        "List saved profiles for this host and show which one is active, as JSON",
      ),
      Command.withHandler(({ host }) =>
        Effect.gen(function* () {
          const profiles = yield* listProfiles(yield* requiredHost(host));
          yield* Console.log(JSON.stringify(profiles, null, 2));
        }),
      ),
    ),
    Command.make("switch", {
      host: hostFlag,
      name: Argument.String("name").pipe(Argument.withSchema(ProfileName)),
    }).pipe(
      Command.withDescription("Make a saved profile and its host the default for later commands"),
      Command.withHandler(({ host, name }) =>
        Effect.gen(function* () {
          const origin = yield* requiredHost(host);
          yield* switchProfile(origin, name);
          yield* Console.log(`Using profile ${name} on ${origin}.`);
        }),
      ),
    ),
    Command.make("logout", targetFlags).pipe(
      Command.withDescription("Remove only the selected profile's saved sign-in"),
      Command.withHandler(({ origin, profile }) =>
        Effect.gen(function* () {
          const host = yield* requiredHost(origin);
          const { name, removed } = yield* logout(host, profile);
          const destination = name === "default" ? host : `${host} (profile ${name})`;
          yield* Console.log(
            removed ? `Signed out of ${destination}.` : `Not signed in to ${destination}.`,
          );
        }),
      ),
    ),
    Command.make("whoami", { host: targetFlags }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        "Print the host, its organization, what the sign-in reaches and how its approvals are answered, as JSON",
      ),
      Command.withHandler(({ host }) =>
        Effect.gen(function* () {
          const target = yield* toolsTarget<never, never>(host, undefined, { fresh: false });
          const { printJson, whoami } = yield* toolsClient;
          const known = yield* whoami(target);
          yield* printJson({
            ...(target.profile === undefined ? {} : { profile: target.profile }),
            host: target.host,
            mcp: target.url,
            ...Schema.encodeSync(McpWhoami)(known),
          });
        }),
      ),
    ),
    Command.make("search", {
      host: targetFlags,
      query: Argument.String("query").pipe(
        Argument.withDescription(
          "Words matched against tool paths, descriptions, input names, and app, account and router labels. Omit it to list a namespace",
        ),
        Argument.optional,
      ),
      namespace: Flag.String("namespace").pipe(
        Flag.withDescription(
          "App slug, such as axiom, or a namespace inside it, such as acme.issues",
        ),
        Flag.optional,
      ),
      limit: Flag.Int("limit").pipe(
        Flag.withDescription("Most items to return; a page ends sooner at its size budget"),
        Flag.optional,
      ),
      offset: Flag.Int("offset").pipe(
        Flag.withDescription("Matches to skip, from a previous page's next.offset"),
        Flag.optional,
      ),
    }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(`Find app tools and their exact paths and input types. ${prints}`),
      Command.withExamples([
        { command: 'executor search "github issues"', description: "Find tools by words" },
        { command: "executor search --namespace github", description: "List one app's tools" },
      ]),
      Command.withHandler(({ host, query, namespace, limit, offset }) =>
        run(host, "search", {
          ...Option.match(query, { onNone: () => ({}), onSome: (query) => ({ query }) }),
          ...Option.match(namespace, {
            onNone: () => ({}),
            onSome: (namespace) => ({ namespace }),
          }),
          ...Option.match(limit, { onNone: () => ({}), onSome: (limit) => ({ limit }) }),
          ...Option.match(offset, { onNone: () => ({}), onSome: (offset) => ({ offset }) }),
        }),
      ),
    ),
    Command.make("describe", {
      host: targetFlags,
      paths: Argument.String("path").pipe(
        Argument.withDescription("Exact tool paths from executor search, at most 20"),
        Argument.atLeast(1),
      ),
    }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        `Print the whole description and TypeScript signature of tools at exact paths. ${prints}`,
      ),
      Command.withHandler(({ host, paths }) => run(host, "describe", { paths })),
    ),
    Command.make("call", {
      host: targetFlags,
      path: Argument.String("path").pipe(
        Argument.withDescription(
          "Exact tool path from executor search. Omit it to pass a JSON array of {path, input} calls as the input, which run concurrently",
        ),
        Argument.optional,
      ),
      input: Flag.String("input").pipe(
        Flag.withDescription("The tool's input as JSON. Default: {}"),
        Flag.optional,
      ),
      inputFile: fileFlag(
        "input-file",
        "Read the input JSON from this file, or from standard input with -",
      ),
      files: filesFlag,
    }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        `Call app tools directly. Use executor execute when one result feeds another, or to keep only part of a large result. ${pauses}`,
      ),
      Command.withExamples([
        {
          command:
            'executor call tools.github.issues.list --input \'{"repo":"acme/web"}\' > issues.json',
          description: "Call one tool and keep its result in a file",
        },
        {
          command: "executor call --input-file calls.json",
          description: "Run a JSON array of {path, input} calls concurrently",
        },
        {
          command:
            "jq -n '{repo:\"acme/web\"}' | executor call tools.github.issues.list --input-file -",
          description: "Read the input from standard input",
        },
      ]),
      Command.withHandler(({ host, path, input, inputFile, files }) =>
        Effect.gen(function* () {
          const json = yield* jsonFrom(input, inputFile, "--input and --input-file", "The input");
          if (Option.isSome(path))
            return yield* run(
              host,
              "call",
              { calls: { path: path.value, input: Option.getOrElse(json, () => ({})) } },
              { files },
            );
          if (Option.isNone(json) || !Array.isArray(json.value))
            return yield* new ToolInputInvalid({
              message:
                "Pass a tool path, or a JSON array of {path, input} calls with --input or --input-file.",
            });
          return yield* run(host, "call", { calls: json.value }, { files });
        }),
      ),
    ),
    Command.make("execute", {
      host: targetFlags,
      code: Flag.String("code").pipe(
        Flag.withDescription("The JavaScript program to run"),
        Flag.optional,
      ),
      file: fileFlag("file", "Read the program from this file, or from standard input with -"),
      files: filesFlag,
    }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        `Run a JavaScript program over your apps, where app tools are async functions such as tools.github.issues.list(input); return only what you need. ${pauses}`,
      ),
      Command.withExamples([
        {
          command: "executor execute --code 'return await tools.search({ query: \"github\" })'",
          description: "Search for tools inside a program",
        },
        {
          command: "executor execute --file program.js > result.json",
          description: "Run a program from a file and keep its result in a file",
        },
      ]),
      Command.withHandler(({ host, code, file, files }) =>
        Effect.gen(function* () {
          const program = yield* textFrom(code, file, "--code and --file");
          if (Option.isNone(program))
            return yield* new ToolInputInvalid({
              message: "Pass the program with --code, or with --file (- reads standard input).",
            });
          return yield* run(host, "execute", { code: program.value }, { files });
        }),
      ),
    ),
    Command.make("resume", {
      host: targetFlags,
      requestId: Argument.String("request-id").pipe(
        Argument.withDescription("The requestId of the paused call or program"),
      ),
      action: Flag.Literals("action", ["accept", "decline", "cancel"]).pipe(
        Flag.withDescription(
          "The person's answer. Required unless approvals are answered in the browser, where it is collected from the approvalUrl page",
        ),
        Flag.optional,
      ),
      content: Flag.String("content").pipe(
        Flag.withDescription("Form fields for accept, as a JSON object"),
        Flag.optional,
      ),
      contentFile: fileFlag(
        "content-file",
        "Read the form fields JSON from this file, or from standard input with -",
      ),
      files: filesFlag,
    }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        `Continue a paused call or program with the person's answer; never run it again instead. ${pauses}`,
      ),
      Command.withExamples([
        { command: "executor resume apr_… --action accept", description: "Approve a paused call" },
        {
          command: "executor resume apr_…",
          description: "Collect an answer given on the approvalUrl page",
        },
      ]),
      Command.withHandler(({ host, requestId, action, content, contentFile, files }) =>
        Effect.gen(function* () {
          const fields = yield* jsonFrom(
            content,
            contentFile,
            "--content and --content-file",
            "The content",
          );
          if (Option.isNone(action)) {
            if (Option.isSome(fields))
              return yield* new ToolInputInvalid({ message: "Pass --action with --content." });
            return yield* run(host, "resume", { requestId }, { resumed: requestId, files });
          }
          return yield* run(
            host,
            "resume",
            {
              requestId,
              response: {
                action: action.value,
                ...Option.match(fields, { onNone: () => ({}), onSome: (content) => ({ content }) }),
              },
            },
            { resumed: requestId, files },
          );
        }),
      ),
    ),
    Command.make("skills", {
      host: targetFlags,
      app: Flag.String("app").pipe(
        Flag.withDescription("App slug. Omit it to list every visible skill"),
        Flag.optional,
      ),
      name: Flag.String("name").pipe(
        Flag.withDescription(
          "Skill to read, such as executor, or a page of one skill, such as deploy.md. Requires --app",
        ),
        Flag.optional,
      ),
      file: Flag.String("file").pipe(
        Flag.withDescription("File the skill lists, to read instead of SKILL.md. Requires --name"),
        Flag.optional,
      ),
      version: Flag.String("version").pipe(
        Flag.withDescription("App version to read the skill from, instead of the active one"),
        Flag.optional,
      ),
      revision: Flag.String("revision").pipe(
        Flag.withDescription(
          "The 12 characters a previous read gave as revision, to fail if the app's skills changed since. Not needed to read",
        ),
        Flag.optional,
      ),
    }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        `List or read the skills apps ship. Start with --app executor --name executor. ${prints}`,
      ),
      Command.withHandler(({ host, ...input }) =>
        run(
          host,
          "skills",
          Object.fromEntries(
            Object.entries(input).flatMap(([key, value]) =>
              Option.isSome(value) ? [[key, value.value]] : [],
            ),
          ),
        ),
      ),
    ),
    Command.make("mcp", { host: targetFlags, executor1: executor1Flags }).pipe(
      Command.withGlobalFlags([headerEnvSetting]),
      Command.withDescription(
        "Serve the resolved host's MCP endpoint over stdio, with this CLI's sign-in, for MCP clients such as `claude mcp add executor -- executor mcp`",
      ),
      Command.withHandler(({ host, executor1 }) =>
        Effect.gen(function* () {
          const unused = withoutEffect(executor1);
          if (unused !== undefined) yield* Console.error(`executor mcp: ${unused}`);
          const unchosen = yield* Config.String("EXECUTOR_AGENT_NOTICE").pipe(
            Config.withDefault(""),
          );
          const notice =
            unchosen === "" || Option.isNone(executor1.scope)
              ? unchosen
              : `${unchosen} ${scopeUnused(executor1.scope.value)}.`;
          const target = yield* toolsTarget(host, localServer, { fresh: true });
          const { relay } = yield* toolsClient;
          const floor = approvalFloor(executor1);
          if (floor === undefined)
            return yield* relay(target, { mentionsShellCommands: true, notice });
          const { withApprovalFloor } = yield* approvalFloors;
          return yield* relay(yield* withApprovalFloor(target, floor), {
            mentionsShellCommands: false,
            notice,
          });
        }).pipe(
          Effect.provideService(References.LogToStderr, true),
          Effect.mapError((failure) => new McpCommandFailed({ failure })),
        ),
      ),
    ),
  ];
};
