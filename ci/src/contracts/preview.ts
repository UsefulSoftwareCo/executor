import { Config, Schema } from "effect";

export const PreviewName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,30}$/u));

export const previewDefaults = {
  portBase: 47100,
  slots: 8,
  cpuWeight: 20,
  memoryMaxGigabytes: 6,
  readyWithinSeconds: 600,
  opencodeModel: "claude-sonnet-5-5",
} as const;

export const surfaces = ["home", "app", "terminal", "opencode"] as const;
export type Surface = (typeof surfaces)[number];

export const previewConfig = Config.all({
  portBase: Config.Port("PREVIEW_PORT_BASE").pipe(Config.withDefault(previewDefaults.portBase)),
  slots: Config.Int("PREVIEW_SLOTS").pipe(Config.withDefault(previewDefaults.slots)),
  cpuWeight: Config.Int("PREVIEW_CPU_WEIGHT").pipe(Config.withDefault(previewDefaults.cpuWeight)),
  memoryMaxGigabytes: Config.Int("PREVIEW_MEMORY_MAX_GB").pipe(
    Config.withDefault(previewDefaults.memoryMaxGigabytes),
  ),
  opencodeModel: Config.String("PREVIEW_OPENCODE_MODEL").pipe(
    Config.withDefault(previewDefaults.opencodeModel),
  ),
  stateRoot: Config.String("PREVIEW_STATE_DIR").pipe(Config.option),
  modelSettings: Config.String("PREVIEW_MODEL_SETTINGS").pipe(Config.option),
});

export const PreviewSettings = Schema.Struct({
  portBase: Schema.Int,
  slots: Schema.Int,
  cpuWeight: Schema.Int,
  memoryMaxGigabytes: Schema.Int,
  opencodeModel: Schema.String,
  stateRoot: Schema.String,
  modelSettings: Schema.String,
});
export type PreviewSettings = typeof PreviewSettings.Type;

export const pinnedTools = {
  ttyd: {
    version: "1.7.7",
    url: "https://github.com/tsl0922/ttyd/releases/download/1.7.7/ttyd.x86_64",
    sha256: "8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55",
    archive: "binary",
    executable: "ttyd",
  },
  opencode: {
    version: "1.19.6",
    url: "https://github.com/sst/opencode/releases/download/v1.19.6/opencode-linux-x64.tar.gz",
    sha256: "47734e08968b30cc22a0bffb6d9feeed76ad4aa743213a12122040392d09a057",
    archive: "tar.gz",
    executable: "opencode",
  },
} as const;
export type PinnedTool = keyof typeof pinnedTools;

export const Ports = Schema.Struct({
  home: Schema.Int,
  app: Schema.Int,
  terminal: Schema.Int,
  opencode: Schema.Int,
});

export const HostReady = Schema.Struct({
  event: Schema.Literal("ready"),
  loopback: Ports,
  pid: Schema.Int,
  localUrl: Schema.String,
  tools: Schema.Array(Schema.String),
  apps: Schema.Array(Schema.String),
  timings: Schema.Record(Schema.String, Schema.Number),
});
export type HostReady = typeof HostReady.Type;

export const HostFailed = Schema.Struct({
  event: Schema.Literal("failed"),
  step: Schema.String,
  detail: Schema.String,
});

export const HostEvent = Schema.Union([HostReady, HostFailed]);

export const PreviewState = Schema.Struct({
  name: Schema.String,
  checkout: Schema.String,
  commit: Schema.String,
  unit: Schema.String,
  tmuxSocket: Schema.String,
  hostname: Schema.String,
  owner: Schema.String,
  tailnet: Ports,
  loopback: Ports,
  pid: Schema.Int,
  localUrl: Schema.String,
  apiKeyFile: Schema.String,
  createdAt: Schema.String,
  timings: Schema.Record(Schema.String, Schema.Number),
});
export type PreviewState = typeof PreviewState.Type;

export class PreviewFailed extends Schema.TaggedError<PreviewFailed>()("PreviewFailed", {
  step: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `${this.step}: ${this.detail}`;
  }
}

export const tailnetPorts = (base: number, slot: number) => ({
  home: base + slot * surfaces.length,
  app: base + slot * surfaces.length + 1,
  terminal: base + slot * surfaces.length + 2,
  opencode: base + slot * surfaces.length + 3,
});

export const unitName = (name: string) => `executor-preview-${name}`;
