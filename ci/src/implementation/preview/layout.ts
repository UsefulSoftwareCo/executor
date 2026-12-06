import { homedir } from "node:os";
import { join } from "node:path";
import { Effect, Option } from "effect";
import { type PreviewSettings, previewConfig } from "../../contracts/preview.ts";

export interface SettingFlags {
  readonly portBase: Option.Option<number>;
  readonly slots: Option.Option<number>;
  readonly cpuWeight: Option.Option<number>;
  readonly memoryMaxGigabytes: Option.Option<number>;
}

export const noFlags: SettingFlags = {
  portBase: Option.none(),
  slots: Option.none(),
  cpuWeight: Option.none(),
  memoryMaxGigabytes: Option.none(),
};

export const resolveSettings = (flags: SettingFlags) =>
  Effect.gen(function* () {
    const config = yield* previewConfig;
    return {
      portBase: Option.getOrElse(flags.portBase, () => config.portBase),
      slots: Option.getOrElse(flags.slots, () => config.slots),
      cpuWeight: Option.getOrElse(flags.cpuWeight, () => config.cpuWeight),
      memoryMaxGigabytes: Option.getOrElse(
        flags.memoryMaxGigabytes,
        () => config.memoryMaxGigabytes,
      ),
      opencodeModel: config.opencodeModel,
      stateRoot: Option.getOrElse(config.stateRoot, () =>
        join(homedir(), ".local", "state", "executor-preview"),
      ),
      modelSettings: Option.getOrElse(config.modelSettings, () =>
        join(homedir(), ".claude", "settings.json"),
      ),
    } satisfies PreviewSettings;
  });

export const toolsRoot = () => join(homedir(), ".local", "share", "executor-preview", "tools");

export const previewLayout = (stateRoot: string, name: string) => {
  const root = join(stateRoot, name);
  return {
    root,
    state: join(root, "state.json"),
    data: join(root, "data"),
    logs: join(root, "logs"),
    work: join(root, "work"),
    seed: join(root, "seed"),
    claude: join(root, "claude"),
    opencode: join(root, "opencode"),
    tmuxConfig: join(root, "tmux.conf"),
    terminalSocket: join(root, "terminal.sock"),
  };
};
export type PreviewLayout = ReturnType<typeof previewLayout>;
