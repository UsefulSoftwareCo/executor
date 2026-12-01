/**
 * Paths on an app's own address that Executor answers itself. A request for
 * one never reaches the app.
 */
export const HOST_PATH_PREFIX = "/_executor/" as const;

/** `GET`: the signed-in caller as JSON, or 401 when nobody is signed in. */
export const SESSION_PATH = "/_executor/session" as const;

/**
 * `GET`, `text/event-stream`: one `change` event each time the app's data
 * changed, and one `deployed` event when a new version takes traffic. The
 * events say only that something happened, never what.
 */
export const CHANGES_PATH = "/_executor/changes" as const;

/** `GET ?name=<account>&return=<path>`: starts linking the named account, then returns to `return`. */
export const LINK_ACCOUNT_PATH = "/_executor/accounts/link" as const;

/** The event names on {@link CHANGES_PATH}. */
export const CHANGE_EVENT = "change" as const;
export const DEPLOYED_EVENT = "deployed" as const;
