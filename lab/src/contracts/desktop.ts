import { Schema, type Effect } from "effect";
import type { Page } from "playwright";
import type { Checkpoint, JourneyStepFailed } from "./journey.ts";

export const desktopEvidence = {
  directory: "desktop",
  mainLog: "main.log",
  dialogs: "dialogs.txt",
  systemOpens: "system-opens.txt",
  menus: "menus.txt",
} as const;

export const systemDialogsVariable = "EXECUTOR_DESKTOP_SYSTEM_DIALOGS";

export const DesktopDialogShown = Schema.Struct({
  kind: Schema.Literals(["message", "error"]),
  parent: Schema.NullOr(Schema.String),
  type: Schema.String,
  title: Schema.String,
  message: Schema.String,
  detail: Schema.String,
  buttons: Schema.Array(Schema.String),
  defaultId: Schema.NullOr(Schema.Number),
  cancelId: Schema.NullOr(Schema.Number),
  checkboxLabel: Schema.NullOr(Schema.String),
});
export type DesktopDialogShown = typeof DesktopDialogShown.Type;

export const SystemOpen = Schema.Struct({ kind: Schema.Literal("open"), target: Schema.String });

export const MenuEntry: Schema.Codec<MenuEntry> = Schema.Struct({
  label: Schema.String,
  role: Schema.NullOr(Schema.String),
  type: Schema.String,
  enabled: Schema.Boolean,
  visible: Schema.Boolean,
  checked: Schema.Boolean,
  accelerator: Schema.NullOr(Schema.String),
  submenu: Schema.NullOr(Schema.Array(Schema.suspend(() => MenuEntry))),
});
export interface MenuEntry {
  readonly label: string;
  readonly role: string | null;
  readonly type: string;
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly checked: boolean;
  readonly accelerator: string | null;
  readonly submenu: ReadonlyArray<MenuEntry> | null;
}

export interface DesktopWindow {
  readonly kind: "window";
  readonly page: Page;
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly read: <A>(
    step: string,
    action: (page: Page) => Promise<A>,
  ) => Effect.Effect<A, JourneyStepFailed>;
  readonly settled: Effect.Effect<void, JourneyStepFailed>;
  readonly closed: Effect.Effect<void, JourneyStepFailed>;
  readonly actClosing: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly navigates: <A, E, R>(
    step: string,
    action: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, JourneyStepFailed | E, R>;
}

export interface DesktopDialog {
  readonly kind: "dialog";
  readonly shown: DesktopDialogShown;
  readonly text: string;
  readonly answer: (button: string) => Effect.Effect<void, JourneyStepFailed>;
}

export interface DesktopMenu {
  readonly kind: "menu";
  readonly path: ReadonlyArray<string>;
}

export interface DesktopWindows {
  readonly kind: "windows";
}

export type DesktopTarget = DesktopWindow | DesktopDialog | DesktopMenu | DesktopWindows;

export interface DesktopStartOptions {
  readonly links?: ReadonlyArray<string>;
  readonly arguments?: ReadonlyArray<string>;
  readonly environment?: Readonly<Record<string, string>>;
  readonly port?: "any" | "setting";
}

export interface DesktopExit {
  readonly code: number | null;
  readonly signal: string | null;
}

export interface DesktopDriver {
  readonly home: string;
  readonly downloads: string;
  readonly dataDirectory: string;
  readonly profileDirectory: string;
  readonly start: (
    options?: DesktopStartOptions,
  ) => Effect.Effect<DesktopWindow, JourneyStepFailed>;
  readonly window: Effect.Effect<DesktopWindow, JourneyStepFailed>;
  readonly windows: DesktopWindows;
  readonly windowTitled: (
    title: string | RegExp,
  ) => Effect.Effect<DesktopWindow, JourneyStepFailed>;
  readonly opens: <E, R>(
    step: string,
    action: Effect.Effect<unknown, E, R>,
  ) => Effect.Effect<DesktopWindow, JourneyStepFailed | E, R>;
  readonly menu: {
    readonly structure: (path?: ReadonlyArray<string>) => Effect.Effect<string, JourneyStepFailed>;
    readonly choose: (path: ReadonlyArray<string>) => Effect.Effect<void, JourneyStepFailed>;
    readonly at: (path: ReadonlyArray<string>) => DesktopMenu;
  };
  readonly dialog: Effect.Effect<DesktopDialog, JourneyStepFailed>;
  readonly systemOpen: Effect.Effect<string, JourneyStepFailed>;
  readonly openLink: (url: string) => Effect.Effect<DesktopExit, JourneyStepFailed>;
  readonly quit: Effect.Effect<DesktopExit, JourneyStepFailed>;
  readonly exited: Effect.Effect<DesktopExit, JourneyStepFailed>;
  readonly checkpoint: (
    id: string,
    behavior: string,
    target: DesktopTarget,
    unordered?: string,
    masked?: ReadonlyArray<{ readonly text: string; readonly as: string }>,
  ) => Effect.Effect<Checkpoint, JourneyStepFailed>;
  readonly unread: Effect.Effect<ReadonlyArray<string>>;
  readonly finish: Effect.Effect<void, JourneyStepFailed>;
}
