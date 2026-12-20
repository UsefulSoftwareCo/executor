import { Schema } from "effect";

export const PermissionName = Schema.Literals([
  "menuBar",
  "shortcuts",
  "floating",
  "startAtLogin",
  "microphone",
  "camera",
  "systemAudio",
  "clipboardRead",
  "notifications",
]);
export type PermissionName = typeof PermissionName.Type;

/** The person did not allow this capability for the app. */
export class DesktopPermissionDenied extends Schema.TaggedError<DesktopPermissionDenied>()(
  "DesktopPermissionDenied",
  { permission: PermissionName },
) {}

/** Another app or program already holds this global shortcut. */
export class ShortcutTaken extends Schema.TaggedError<ShortcutTaken>()("ShortcutTaken", {
  accelerator: Schema.String,
}) {}

/** The desktop does not accept the input, such as a title that is too long. */
export class DesktopInvalidInput extends Schema.TaggedError<DesktopInvalidInput>()(
  "DesktopInvalidInput",
  {
    message: Schema.String,
  },
) {}

/**
 * The page is in the desktop app, but this computer cannot do this (system
 * audio on Linux, for one), or the desktop closed the bridge.
 */
export class DesktopUnsupported extends Schema.TaggedError<DesktopUnsupported>()(
  "DesktopUnsupported",
  {},
) {}

/** The app may hear system audio, but macOS has not allowed Executor to record it. Try again after System Settings. */
export class SystemAudioBlocked extends Schema.TaggedError<SystemAudioBlocked>()(
  "SystemAudioBlocked",
  {},
) {}

export type DesktopError =
  | DesktopPermissionDenied
  | ShortcutTaken
  | DesktopInvalidInput
  | DesktopUnsupported
  | SystemAudioBlocked;

/** The plain tagged objects the bridge rejects with, as they cross the desktop's preload. */
const Rejection = Schema.Union([
  Schema.TaggedStruct("DesktopUnavailable", {}),
  Schema.TaggedStruct("DesktopPermissionDenied", { permission: PermissionName }),
  Schema.TaggedStruct("ShortcutTaken", { accelerator: Schema.String }),
  Schema.TaggedStruct("DesktopInvalidInput", { message: Schema.String }),
  Schema.TaggedStruct("SystemAudioBlocked", {}),
]);
const decodeRejection = Schema.decodeUnknownOption(Rejection);

/**
 * A bridge rejection as a typed error. The page only gets here when the bridge
 * exists, so the bridge's `DesktopUnavailable` means "not on this computer".
 * Anything unrecognised is a defect.
 */
export const fromRejection = (cause: unknown): DesktopError | undefined => {
  const rejection = decodeRejection(cause);
  if (rejection._tag === "None") return undefined;
  const value = rejection.value;
  switch (value._tag) {
    case "DesktopUnavailable":
      return new DesktopUnsupported();
    case "DesktopPermissionDenied":
      return new DesktopPermissionDenied({ permission: value.permission });
    case "ShortcutTaken":
      return new ShortcutTaken({ accelerator: value.accelerator });
    case "DesktopInvalidInput":
      return new DesktopInvalidInput({ message: value.message });
    case "SystemAudioBlocked":
      return new SystemAudioBlocked();
  }
};
