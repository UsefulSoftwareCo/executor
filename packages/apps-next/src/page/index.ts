// oxlint-disable-next-line typescript/triple-slash-reference -- external: a wildcard module declaration (*.css, for `import "apps/theme.css"`) only reaches an author's project through a reference from the package entry.
/// <reference path="../css-modules.d.ts" />
/**
 * `apps/page`: what an app's page imports from Executor. All of it is Effect.
 *
 * - `Session`: who is signed in, the same value the server sees.
 * - `client(Api)`: a typed client for the app's own `HttpApi`, whose queries
 *   refresh when the app's data changes.
 * - `Changes`: the change stream underneath, for pages that want it directly.
 * - `Accounts.link(name)`: send the person to link an account, and back.
 */
export * as Session from "./Session.ts";
export * as Changes from "./Changes.ts";
export * as Accounts from "./Accounts.ts";
export { client, withDataKey } from "./client.ts";
export { dataKey } from "./Changes.ts";
export { session } from "./Session.ts";
export { NotSignedIn, PageRequestFailed } from "./errors.ts";
export { PageOrigin, pageHttpClient } from "./http.ts";
export * from "./paths.ts";
