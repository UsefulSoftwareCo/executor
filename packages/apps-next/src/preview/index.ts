/**
 * `apps/preview`: an app's demo, running in a visitor's browser with no Executor and no network.
 *
 * An app with a page (`ui/`) may add `preview.ts` at its root:
 *
 * ```ts
 * import * as Preview from "apps/preview"
 * import { Effect } from "effect"
 * import { SqlClient } from "effect/sql"
 *
 * export default Preview.define({
 *   session: { id: "maya", name: "Maya Chen", email: "maya@example.com" },
 *   seed: Effect.gen(function* () {
 *     const sql = yield* SqlClient.SqlClient
 *     yield* sql`INSERT INTO notes (text) VALUES (${"Welcome"})`
 *   }),
 * })
 * ```
 *
 * Executor builds the app's server and page into one sandboxed page, over SQLite in WASM, and
 * shows it on the app's listing. The page's own requests reach the app in the tab; the app's
 * outbound requests reach only `http`.
 */
export {
  define,
  offline,
  respond,
  type PreviewConfig,
  type PreviewServices,
  type TestCredential,
} from "./config.ts";
export {
  make,
  PREVIEW_ORIGIN,
  type Migration,
  type PreviewApp,
  type RuntimeOptions,
} from "./runtime.ts";
export { boot, type BootedPreview, type BootOptions, type PreviewMessage } from "./page.ts";
export {
  PREVIEW_BOOT,
  PREVIEW_CSP,
  PREVIEW_CSP_HEADER,
  PREVIEW_FILES,
  PREVIEW_SQLITE_PATH,
  previewBootSource,
  SQLITE_GLOBAL,
} from "./entry.ts";
export * as SqliteWasm from "./SqliteWasm.ts";
