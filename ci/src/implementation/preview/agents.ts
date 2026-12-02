import { join } from "node:path";
import { Console, Effect, FileSystem, Option, Redacted, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PreviewFailed } from "../../contracts/preview.ts";
import type { PreviewLayout } from "./layout.ts";
import { type ModelAccess, readModelAccess } from "./model.ts";
import { run } from "./run.ts";

const keyVariable = "EXECUTOR_PREVIEW_KEY";

const writeJson = (file: string, value: unknown) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  });

export const opencodePaths = (layout: PreviewLayout) => ({
  config: join(layout.opencode, "opencode.json"),
  xdg: {
    XDG_CONFIG_HOME: join(layout.opencode, "config"),
    XDG_DATA_HOME: join(layout.opencode, "data"),
    XDG_STATE_HOME: join(layout.opencode, "state"),
    XDG_CACHE_HOME: join(layout.opencode, "cache"),
  },
});

export const writeAgentConfigs = (options: {
  readonly layout: PreviewLayout;
  readonly mcpUrl: string;
  readonly claudeModel: string | undefined;
  readonly opencodeModel: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { layout } = options;
    const opencode = opencodePaths(layout);
    for (const directory of [layout.work, layout.claude, ...Object.values(opencode.xdg)])
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* writeJson(join(layout.claude, ".claude.json"), {
      hasCompletedOnboarding: true,
      autoUpdates: false,
      theme: "dark",
      projects: {
        [layout.work]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true },
      },
    });
    yield* writeJson(join(layout.claude, "settings.json"), {
      ...(options.claudeModel === undefined ? {} : { model: options.claudeModel }),
      permissions: { allow: ["mcp__executor"] },
    });
    yield* writeJson(join(layout.claude, "mcp.json"), {
      mcpServers: {
        executor: {
          type: "http",
          url: options.mcpUrl,
          headers: { Authorization: `Bearer \${${keyVariable}}` },
        },
      },
    });
    yield* writeJson(opencode.config, {
      $schema: "https://opencode.ai/config.json",
      model: `anthropic/${options.opencodeModel}`,
      autoupdate: false,
      share: "disabled",
      provider: {
        anthropic: {
          options: {
            baseURL: "{env:PREVIEW_ANTHROPIC_BASE_URL}/v1",
            apiKey: "{env:PREVIEW_ANTHROPIC_KEY}",
          },
          models: { [options.opencodeModel]: {} },
        },
      },
      mcp: {
        executor: {
          type: "remote",
          url: options.mcpUrl,
          oauth: false,
          headers: { Authorization: `Bearer {env:${keyVariable}}` },
        },
      },
    });
  });

const Keys = Schema.Struct({ apiKey: Schema.String });

export const readApiKey = (keyFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs
      .readFileString(keyFile)
      .pipe(
        Effect.mapError(
          () => new PreviewFailed({ step: "read key", detail: `cannot read ${keyFile}` }),
        ),
      );
    const keys = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Keys))(text).pipe(
      Effect.mapError(
        () => new PreviewFailed({ step: "read key", detail: `${keyFile} is invalid` }),
      ),
    );
    return Redacted.make(keys.apiKey);
  });

export const claudeEnvironment = (
  layout: PreviewLayout,
  key: Redacted.Redacted<string>,
  access: Option.Option<ModelAccess>,
) => ({
  CLAUDE_CONFIG_DIR: layout.claude,
  DISABLE_AUTOUPDATER: "1",
  ANTHROPIC_API_KEY: undefined,
  [keyVariable]: key,
  ...Option.match(access, {
    onNone: () => ({}),
    onSome: (model) => ({ ANTHROPIC_BASE_URL: model.baseUrl, ANTHROPIC_AUTH_TOKEN: model.token }),
  }),
});

export const opencodeEnvironment = (
  layout: PreviewLayout,
  key: Redacted.Redacted<string>,
  access: Option.Option<ModelAccess>,
) => {
  const paths = opencodePaths(layout);
  return {
    ...paths.xdg,
    OPENCODE_CONFIG: paths.config,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    [keyVariable]: key,
    ...Option.match(access, {
      onNone: () => ({}),
      onSome: (model) => ({
        PREVIEW_ANTHROPIC_BASE_URL: model.baseUrl,
        PREVIEW_ANTHROPIC_KEY: model.token,
      }),
    }),
  };
};

const joinScope = (unit: string) =>
  run("busctl", [
    "--user",
    "call",
    "org.freedesktop.systemd1",
    "/org/freedesktop/systemd1",
    "org.freedesktop.systemd1.Manager",
    "AttachProcessesToUnit",
    "ssau",
    unit,
    "/",
    "1",
    String(process.pid),
  ]).pipe(
    Effect.flatMap((result) =>
      result.code === 0
        ? Effect.void
        : Console.error(
            `Could not move Claude Code into ${unit}, so it runs outside the preview's CPU and memory limits: ${result.stderr.trim()}`,
          ),
    ),
  );

export const runClaude = (layout: PreviewLayout, modelSettings: string, unit: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* joinScope(unit);
    const access = yield* readModelAccess(modelSettings).pipe(
      Effect.catch((error) =>
        Console.error(`No model access: ${error.message}`).pipe(
          Effect.as(Option.none<ModelAccess>()),
        ),
      ),
    );
    if (Option.isNone(access))
      yield* Console.error(
        `No model access found in ${modelSettings}. Claude Code will start, but cannot answer.`,
      );
    const key = yield* readApiKey(join(layout.data, "keys.json"));
    const code = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(
            "claude",
            ["--mcp-config", join(layout.claude, "mcp.json"), "--strict-mcp-config"],
            {
              cwd: layout.work,
              extendEnv: true,
              env: claudeEnvironment(layout, key, access),
              stdin: "inherit",
              stdout: "inherit",
              stderr: "inherit",
              detached: false,
            },
          ),
        );
        return yield* child.exitCode;
      }),
    ).pipe(
      Effect.mapError((error) => new PreviewFailed({ step: "claude", detail: error.message })),
    );
    return code;
  });
