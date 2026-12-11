import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { PreviewFailed, previewDefaults, unitName } from "../contracts/preview.ts";
import { runClaude } from "../implementation/preview/agents.ts";
import { doctor, down, list, up } from "../implementation/preview/commands.ts";
import { runHost } from "../implementation/preview/host.ts";
import { noFlags, previewLayout, resolveSettings } from "../implementation/preview/layout.ts";

const settingFlags = {
  portBase: Flag.Int("port-base").pipe(
    Flag.withDescription(
      `First tailnet HTTPS port of the preview range (PREVIEW_PORT_BASE, default ${previewDefaults.portBase})`,
    ),
    Flag.optional,
  ),
  slots: Flag.Int("slots").pipe(
    Flag.withDescription(
      `Previews the range holds, four ports each (PREVIEW_SLOTS, default ${previewDefaults.slots})`,
    ),
    Flag.optional,
  ),
  cpuWeight: Flag.Int("cpu-weight").pipe(
    Flag.withDescription(
      `systemd CPUWeight of the preview scope (PREVIEW_CPU_WEIGHT, default ${previewDefaults.cpuWeight})`,
    ),
    Flag.optional,
  ),
  memoryMaxGigabytes: Flag.Int("memory-max-gb").pipe(
    Flag.withDescription(
      `systemd MemoryMax of the preview scope in GB (PREVIEW_MEMORY_MAX_GB, default ${previewDefaults.memoryMaxGigabytes})`,
    ),
    Flag.optional,
  ),
};

const nameFlag = Flag.String("name").pipe(
  Flag.withDescription(
    "Preview name: lowercase letters, digits and dashes; defaults to the checkout's directory name",
  ),
  Flag.optional,
);

const upCommand = Command.make("up", {
  name: nameFlag,
  checkout: Flag.Directory("checkout").pipe(
    Flag.withDescription("Checkout to preview; defaults to the current git checkout"),
    Flag.optional,
  ),
  skipBuild: Flag.Boolean("skip-build").pipe(
    Flag.withDescription("Use the checkout's existing build"),
    Flag.withDefault(false),
  ),
  ...settingFlags,
}).pipe(
  Command.withDescription(
    "Build this checkout, start it as a private Local instance with Claude Code and opencode connected, and serve it on the tailnet",
  ),
  Command.withHandler((input) =>
    up({
      name: input.name,
      checkout: input.checkout,
      build: !input.skipBuild,
      flags: input,
    }),
  ),
);

const downCommand = Command.make("down", {
  name: Argument.String("name").pipe(Argument.withDescription("Preview to remove")),
  ...settingFlags,
}).pipe(
  Command.withDescription("Stop a preview and remove its processes, serve entries and files"),
  Command.withHandler((input) => down(input.name, input)),
);

const listCommand = Command.make("list", settingFlags).pipe(
  Command.withDescription("List previews and their links"),
  Command.withHandler((input) => list(input)),
);

const doctorCommand = Command.make("doctor", {
  name: Argument.String("name").pipe(Argument.optional),
  ...settingFlags,
}).pipe(
  Command.withDescription("Check, without changing anything, previews and model access"),
  Command.withHandler((input) => doctor(input.name, input)),
);

const Ports = Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.Int]);

const hostCommand = Command.make("host", {
  name: Flag.String("name"),
  checkout: Flag.String("checkout"),
  hostname: Flag.String("hostname"),
  owner: Flag.String("owner"),
  ports: Flag.String("ports"),
  skipBuild: Flag.Boolean("skip-build").pipe(Flag.withDefault(false)),
}).pipe(
  Command.withDescription("Internal: the process that owns one preview, run inside its scope"),
  Command.withHandler((input) =>
    Effect.gen(function* () {
      const settings = yield* resolveSettings(noFlags);
      const [home, app, terminal, opencode] = yield* Schema.decodeUnknownEffect(Ports)(
        input.ports.split(",").map(Number),
      ).pipe(Effect.mapError(() => new PreviewFailed({ step: "host", detail: "bad --ports" })));
      return yield* Effect.scoped(
        runHost({
          name: input.name,
          checkout: input.checkout,
          hostname: input.hostname,
          owner: input.owner,
          tailnet: { home, app, terminal, opencode },
          build: !input.skipBuild,
          settings,
        }),
      );
    }),
  ),
);

const agentCommand = Command.make("agent", {
  kind: Argument.Literals("kind", ["claude"]),
  name: Flag.String("name"),
}).pipe(
  Command.withDescription("Internal: run an agent CLI connected to a preview"),
  Command.withHandler((input) =>
    Effect.gen(function* () {
      const settings = yield* resolveSettings(noFlags);
      const code = yield* runClaude(
        previewLayout(settings.stateRoot, input.name),
        settings.modelSettings,
        `${unitName(input.name)}.scope`,
      );
      yield* Effect.sync(() => (process.exitCode = code));
    }),
  ),
);

const preview = Command.make("preview").pipe(
  Command.withDescription("Private previews of this checkout on the tailnet"),
  Command.withSubcommands([
    upCommand,
    downCommand,
    listCommand,
    doctorCommand,
    hostCommand,
    agentCommand,
  ]),
);

NodeRuntime.runMain(
  Command.run(preview, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerNodeHttp)),
  ),
);
