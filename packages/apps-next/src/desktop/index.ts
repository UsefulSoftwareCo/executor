/**
 * `apps/desktop`: the optional `Desktop` service, present when a page is open
 * in the Executor desktop app and absent in a browser tab.
 */
export { Desktop, DesktopWindow, find, fromWindow, layer, make } from "./Desktop.ts";
export type { DesktopShape, PermissionState, WindowOptions } from "./Desktop.ts";
export {
  DesktopInvalidInput,
  DesktopPermissionDenied,
  DesktopUnsupported,
  PermissionName,
  ShortcutTaken,
  SystemAudioBlocked,
} from "./errors.ts";
export type { DesktopError } from "./errors.ts";
