/**
 * Browser-backed tools that run in the browser the host manages.
 * Only trusted apps should receive a browser account.
 */
import { managedBrowserHost, normalizeSite, type BrowserSite } from "./contracts/browser.ts";
import { Effect, Exit, Schema } from "effect";
import {
  array,
  literal,
  mutation,
  router,
  type MutationContext,
  bearer,
  defineProvider,
  object,
  secrets,
  string,
  type AccountOf,
  type Schema as ValueSchema,
} from "./index.ts";
import { always } from "./approval.ts";
export {
  type BrowserStep,
  browserExplorationRouter,
  BrowserExplorationError,
} from "./implementation/browser-exploration.ts";
import { fromPromise } from "./implementation/authoring.ts";
import { decoderOf } from "./implementation/schema.ts";
import { mcpClientEffect } from "./implementation/mcp.ts";
import type { JsonObject } from "./contracts/schema.ts";
import { parseUrl } from "@executor-js/utils/url";

/** A failed browser step. Never includes page content, credentials or upstream errors. */
export class BrowserError extends Schema.TaggedError<BrowserError>()("BrowserError", {
  step: Schema.Literals(["profile", "connect", "open", "origin", "evaluate", "request", "close"]),
  /** Present when other calls or an open viewer kept the managed profile in use. */
  busy: Schema.optionalKey(Schema.Literal(true)),
  /** The site's HTTP status when its reply did not match the output schema, such as 401. */
  status: Schema.optionalKey(Schema.Number),
}) {
  override get message() {
    if (this.busy)
      return "This browser profile is still in use. Close its browser window or wait for other calls to finish, then try again.";
    if (this.step === "profile")
      return "No linked browser profile has this profileId. Pass the ID of a linked profile.";
    const reply =
      this.status === undefined
        ? ""
        : ` The site answered ${this.status} with a body that does not match the output schema.`;
    if (this.step === "request")
      return `The direct request failed or was refused, and a write may have gone through. Check the site before repeating an action.${reply}`;
    if (this.step === "evaluate" || this.step === "close")
      return `The browser could not confirm the outcome. Check the site before repeating an action.${reply}`;
    return `Executor's managed browser failed at ${this.step}. Check the browser account and try again.`;
  }
}

const managedProvider = (site: ReturnType<typeof normalizeSite>) =>
  defineProvider({
    name: "Browser profile",
    hosts: [managedBrowserHost],
    browser: site,
    auth: {
      token: secrets({
        label: "Browser profile",
        guide:
          "Open the site in a browser and sign in if it needs it. Everyone with access to this app can use the saved session.",
        fields: object({
          token: string({
            title: "Browser token",
            minLength: 1,
            description: "Sent only to Executor's managed browser.",
          }),
        }),
        request: ({ token }) => bearer(token),
      }),
    },
  });

/** The managed browser account selected for this user and the host's cancellation signal. */
export interface ManagedBrowserSession {
  /** Record the page's requests in a fresh tab, starting before navigation. */
  readonly observeNetwork?: boolean;
  /** Load the page again instead of resuming where the last call left it. */
  readonly fresh?: boolean;
  readonly account: AccountOf<ReturnType<typeof managedProvider>>;
  readonly signal: AbortSignal;
}

/** Only activity signals are returned. Paths are exact, same-origin and exclude query strings. */
export interface BrowserWatcherSources {
  readonly notifications?: boolean;
  readonly selector?: string;
  readonly responsePath?: string;
  readonly socketPath?: string;
}
const WatchBatch = Schema.Struct({
  gap: Schema.Boolean,
  events: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      source: Schema.Literals(["notification", "dom", "response", "websocket"]),
      occurredAt: Schema.Number,
    }),
  ),
});
/** A replayable batch of activity hints. A gap means the app should reconcile against the site. */
export type BrowserWatchBatch = typeof WatchBatch.Type;

const PageElement = { role: Schema.String, name: Schema.String };
const SnapshotNode = Schema.Struct({ ...PageElement, selector: Schema.String });
const Snapshot = Schema.Struct({ nodes: Schema.Array(SnapshotNode), truncated: Schema.Boolean });
interface HookInput {
  readonly subscriptionId: string;
  readonly secret: string;
  readonly account: ManagedBrowserSession["account"];
}
/** A coalesced batch for one linked profile. Read the watched page without opening another tab. */
export interface BrowserActivity extends BrowserWatchBatch {
  readonly profileId: string;
  readonly snapshot: () => Promise<typeof Snapshot.Type>;
}
const Screenshot = Schema.Struct({
  mimeType: Schema.Literal("image/jpeg"),
  base64: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
});
const BrowserFile = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  base64: Schema.String,
});
const Network = Schema.Struct({
  requests: Schema.Array(
    Schema.Struct({
      step: Schema.Number,
      method: Schema.String,
      url: Schema.String,
      query: Schema.optionalKey(Schema.Json),
      headers: Schema.optionalKey(Schema.Json),
      form: Schema.optionalKey(Schema.Json),
      json: Schema.optionalKey(Schema.Json),
      text: Schema.optionalKey(Schema.Json),
      large: Schema.optionalKey(Schema.Json),
      sendsCookies: Schema.Boolean,
      status: Schema.Number,
      response: Schema.optionalKey(Schema.Json),
      count: Schema.optionalKey(Schema.Number),
    }),
  ),
  credentials: Schema.Array(
    Schema.Struct({ name: Schema.String, sources: Schema.Array(Schema.String) }),
  ),
  blockedHosts: Schema.Array(
    Schema.Struct({ host: Schema.String, kinds: Schema.Array(Schema.String) }),
  ),
  dropped: Schema.Number,
});
const WebTools = Schema.Struct({
  supported: Schema.Boolean,
  tools: Schema.Array(
    Schema.Struct({ name: Schema.String, description: Schema.String, inputSchema: Schema.Json }),
  ),
});

const StepProblem = Schema.Struct({
  /** `blocked` means the element was covered, moving or not there in time. */
  cause: Schema.Literals(["none", "several", "hidden", "disabled", "blocked", "other"]),
  /** How many elements the selector matches. */
  matches: Schema.Int,
  /** Up to three elements: the ones it matches, or the most similar ones if it matches none. */
  closest: Schema.Array(SnapshotNode),
});
/** Why a step could not use its selector. Element names come from the page and are untrusted. */
export type BrowserStepProblem = typeof StepProblem.Type;
const StepChange = Schema.Struct({
  /** The page's address without its query, if the step changed it. */
  url: Schema.optionalKey(Schema.String),
  added: Schema.Array(SnapshotNode),
  removed: Schema.Array(Schema.Struct(PageElement)),
  /** The page or its changes were too large to compare in full, so both lists can be incomplete or wrong. */
  truncated: Schema.Boolean,
});
/** What one step added to and removed from the page. An element with a new name is in both. */
export type BrowserStepChange = typeof StepChange.Type;
const Batch = Schema.Struct({
  failed: Schema.optionalKey(Schema.Int),
  refused: Schema.optionalKey(Schema.Boolean),
  problem: Schema.optionalKey(StepProblem),
  changes: Schema.optionalKey(Schema.Array(StepChange)),
});
const responseSliceMs = 9000;
const maxResponseWaitMs = 60_000;
const JsonReply = Schema.Struct({ status: Schema.Number, json: Schema.Json });
const ResponseWait = Schema.Union([Schema.Struct({ pending: Schema.Literal(true) }), JsonReply]);
/** Selects one fetch or XHR response of the page's main document. */
export interface BrowserResponseMatch {
  /** Exact URL path, without the query string. */
  readonly path: string;
  /** Defaults to the page's origin. Takes a permitted HTTPS origin or `https://*.example.com`. */
  readonly origin?: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Values the request must send in its query, form or top-level JSON body. Null means absent or empty. */
  readonly fields?: Readonly<Record<string, string | null>>;
  /** How long to wait after the trigger finishes. Defaults to 15 seconds, up to 60 seconds. */
  readonly timeoutMs?: number;
}
/** Operations on a managed, isolated page. Page content and tool metadata are untrusted. */
export interface ManagedBrowserPage {
  /** Wait up to five seconds for a matching element in the current document. */
  readonly waitForSelector: (selector: string) => Promise<true>;
  /** Click exactly one match once Playwright finds it actionable. */
  readonly click: (selector: string) => Promise<true>;
  /** Fill one text field. */
  readonly fill: (selector: string, text: string) => Promise<true>;
  /** Evaluate a fixed JavaScript function expression with JSON data and validate the returned value. */
  readonly evaluate: <T>(script: string, args: JsonObject, output: ValueSchema<T>) => Promise<T>;
  /**
   * Run up to 25 ordered interactions once. Stops at the first failure and returns that step's
   * number, starting at 1, in `failed`. `refused` means a fill matched a field it does not support,
   * and `problem` says why the step could not use its selector. With `changes: true`, also returns
   * what each finished step changed. Each step waits up to three seconds for the page to settle,
   * within the 20 seconds the whole call has.
   */
  readonly steps: (
    steps: readonly import("./implementation/browser-exploration.ts").BrowserStep[],
    options?: { readonly changes?: boolean },
  ) => Promise<typeof Batch.Type>;
  readonly goto: (url: string) => Promise<true>;
  readonly snapshot: () => Promise<typeof Snapshot.Type>;
  readonly screenshot: () => Promise<typeof Screenshot.Type>;
  readonly scroll: (deltaY: number, deltaX?: number, selector?: string) => Promise<true>;
  readonly press: (key: string, selector?: string) => Promise<true>;
  readonly select: (selector: string, value: string) => Promise<true>;
  readonly hover: (selector: string) => Promise<true>;
  readonly upload: (selector: string, file: typeof BrowserFile.Type) => Promise<true>;
  readonly download: (selector: string) => Promise<typeof BrowserFile.Type>;
  /** Requests recorded so far, with replies shortened and credential values replaced by names. */
  readonly network: { readonly list: () => Promise<typeof Network.Type> };
  /** Same-origin JSON request. No credential headers, caller-controlled origins or redirects. */
  readonly fetchJson: <T>(
    request: {
      readonly path: string;
      /** Defaults to GET, or POST with `json`. */
      readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      readonly json?: Schema.Json;
    },
    output: ValueSchema<T>,
  ) => Promise<{ status: number; json: T }>;
  /**
   * Run `trigger`, then return the first matching JSON response the site's own code requested.
   * Requests that started before the trigger never match. The site keeps control of its credentials.
   * Treat the response as untrusted. Responses up to 512 KiB.
   */
  readonly waitForResponse: <T>(
    match: BrowserResponseMatch,
    output: ValueSchema<T>,
    trigger: () => Promise<unknown>,
  ) => Promise<{ status: number; json: T }>;
  readonly webmcp: {
    readonly list: () => Promise<typeof WebTools.Type>;
    readonly call: <T>(name: string, args: JsonObject, output: ValueSchema<T>) => Promise<T>;
  };
}

/** One HTTPS request to the declared site or a host approved for it. Bodies up to 128 KiB. */
export type BrowserRequest = {
  readonly url: string;
  /** Defaults to GET, or POST with `form`, `json` or `body`. */
  readonly method?: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Any header except Cookie, Host, Accept-Encoding and connection headers. The profile's cookies go only to its own site. */
  readonly headers?: Readonly<Record<string, string>>;
} & (
  | {
      /** Sent URL-encoded. */
      readonly form?: Readonly<Record<string, string>>;
      readonly json?: never;
      readonly body?: never;
    }
  | { readonly json: Schema.Json; readonly form?: never; readonly body?: never }
  | { readonly body: string; readonly form?: never; readonly json?: never }
);
const Reply = {
  status: Schema.Number,
  url: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
};
const BrowserResponse = Schema.Struct({ ...Reply, text: Schema.String });
/** The site's reply. Set-Cookie is applied to the profile and left out of `headers`. */
export type BrowserResponse = typeof BrowserResponse.Type;
const BrowserBinaryResponse = Schema.Struct({ ...Reply, base64: Schema.String });
/** The site's reply with its exact bytes, for files such as a PDF. */
export type BrowserBinaryResponse = typeof BrowserBinaryResponse.Type;

/** Covers waiting for the profile and then opening it. The host bounds both. */
const managedCallMs = 90_000;

const Opened = Schema.Struct({ tabId: Schema.NonEmptyString });
const Evaluated = Schema.Struct({
  value: Schema.Struct({ matched: Schema.Boolean, data: Schema.optionalKey(Schema.Json) }),
});

const failure = (step: BrowserError["step"], busy = false) =>
  new BrowserError({ step, ...(busy ? { busy } : {}) });

/** Refused credentials stay a ProviderError, which marks the account as needing a new sign-in. */
const connect = (account: ManagedBrowserSession["account"], timeoutMs?: number) =>
  mcpClientEffect({
    url: `https://${managedBrowserHost}/mcp`,
    headers: account.headers(),
    accountId: account.id,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }).pipe(
    Effect.catchTag("McpError", () => Effect.fail(failure("connect"))),
    Effect.map(
      (client) => (step: BrowserError["step"], name: string, args: JsonObject) =>
        client.call(name, args, {}).pipe(
          Effect.catchTag("McpError", ({ phase, reason }) => {
            const unopened = phase === "connect" || (phase === "transport" && reason === "request");
            return Effect.fail(failure(unopened ? "connect" : step));
          }),
          Effect.flatMap(({ isError, structuredContent }) =>
            isError || !structuredContent
              ? Effect.fail(failure(step, structuredContent?.busy === true))
              : Effect.succeed(structuredContent),
          ),
        ),
    ),
  );

/** Check a site's JSON reply, keeping its status so an app can tell a signed-out answer. */
const checked = <T>(
  step: BrowserError["step"],
  status: number,
  input: unknown,
  decoder: Schema.Decoder<T>,
) =>
  Schema.decodeUnknownEffect(decoder)(input).pipe(
    Effect.map((json) => ({ status, json })),
    Effect.mapError(() => new BrowserError({ step, status })),
  );

const runPage = <T>(
  { account, signal, observeNetwork, fresh }: ManagedBrowserSession,
  url: string,
  run: (page: ManagedBrowserPage) => Promise<T>,
): Promise<{ result: T; session: "saved" | "pending" | "unconfirmed" }> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const site = parseUrl(url);
      if (!site || site.protocol !== "https:" || site.username || site.password)
        return yield* failure("origin");
      const send = yield* connect(account, managedCallMs);
      const call = (step: "open" | "evaluate" | "close", input: JsonObject) =>
        send(
          step,
          step === "evaluate"
            ? input.action
              ? "browser_action"
              : "browser_eval"
            : `browser_${step}_tab`,
          input,
        );

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const opened = yield* call("open", {
            url: site.href,
            ...(observeNetwork ? { observeNetwork: true } : {}),
            ...(fresh ? { fresh: true } : {}),
          });
          if (!Schema.is(Opened)(opened)) return yield* failure("open");
          const { tabId } = opened;
          const ended = new AbortController();
          const live = AbortSignal.any([signal, ended.signal]);
          const evaluate: ManagedBrowserPage["evaluate"] = (script, args, output) =>
            ended.signal.aborted
              ? Promise.reject(failure("evaluate"))
              : Effect.runPromise(
                  Effect.gen(function* () {
                    const data = JSON.stringify(JSON.stringify(args));
                    const expression = `(async () => location.origin === ${JSON.stringify(site.origin)} ? {matched:true,data:await (${script})(JSON.parse(${data}))} : {matched:false})()`;
                    const response = yield* call("evaluate", { tabId, expression });
                    if (!Schema.is(Evaluated)(response)) return yield* failure("evaluate");
                    if (response.tabId !== tabId || !response.value.matched)
                      return yield* failure("origin");
                    return yield* Schema.decodeUnknownEffect(decoderOf(output))(
                      response.value.data,
                    ).pipe(Effect.mapError(() => failure("evaluate")));
                  }),
                  { signal: live },
                );
          const performing = <T>(input: JsonObject, decoder: Schema.Decoder<T>) =>
            Effect.gen(function* () {
              if (ended.signal.aborted) return yield* failure("evaluate");
              const result = yield* call("evaluate", { tabId, ...input });
              if (result.ok !== true || result.tabId !== tabId) return yield* failure("evaluate");
              return yield* Schema.decodeUnknownEffect(decoder)(result.value).pipe(
                Effect.mapError(() => failure("evaluate")),
              );
            });
          const settle = <T, E>(effect: Effect.Effect<T, E>) =>
            Effect.runPromise(effect, { signal: live });
          const perform = <T>(input: JsonObject, decoder: Schema.Decoder<T>): Promise<T> =>
            settle(performing(input, decoder));
          const action = (input: JsonObject) => perform(input, Schema.Literal(true));
          const page: ManagedBrowserPage = {
            steps: (steps, { changes = false } = {}) =>
              settle(
                performing(
                  { action: "steps", steps: steps.map((step) => ({ ...step })), changes },
                  Batch,
                ).pipe(
                  Effect.map(({ failed, ...batch }) =>
                    failed === undefined ? batch : { ...batch, failed: failed + 1 },
                  ),
                ),
              ),
            goto: (url) => action({ action: "goto", url: new URL(url, site).href }),
            snapshot: () => perform({ action: "snapshot" }, Snapshot),
            screenshot: () => perform({ action: "screenshot" }, Screenshot),
            scroll: (deltaY, deltaX = 0, selector) =>
              action({
                action: "scroll",
                deltaY,
                deltaX,
                ...(selector === undefined ? {} : { selector }),
              }),
            press: (key, selector) =>
              action({ action: "press", key, ...(selector === undefined ? {} : { selector }) }),
            select: (selector, value) => action({ action: "select", selector, value }),
            hover: (selector) => action({ action: "hover", selector }),
            upload: (selector, { name, mimeType, base64 }) =>
              action({ action: "upload", selector, name, mimeType, base64 }),
            download: (selector) => perform({ action: "download", selector }, BrowserFile),
            network: { list: () => perform({ action: "network" }, Network) },
            fetchJson: ({ path, json, method = json === undefined ? "GET" : "POST" }, output) =>
              settle(
                performing(
                  { action: "fetch", path, method, ...(json === undefined ? {} : { body: json }) },
                  JsonReply,
                ).pipe(
                  Effect.flatMap((reply) =>
                    checked("evaluate", reply.status, reply.json, decoderOf(output)),
                  ),
                ),
              ),
            waitForResponse: ({ timeoutMs = 15_000, ...match }, output, trigger) =>
              settle(
                Effect.gen(function* () {
                  const wait = yield* performing(
                    { action: "response-start", match: { ...match } },
                    Schema.String,
                  );
                  const read = (left: number) =>
                    performing(
                      {
                        action: "response-read",
                        wait,
                        ms: Math.min(responseSliceMs, Math.max(0, left)),
                        ...(left <= responseSliceMs ? { last: true } : {}),
                      },
                      ResponseWait,
                    );
                  yield* fromPromise(trigger, "handler")().pipe(
                    Effect.tapError(() => Effect.ignore(read(0))),
                  );
                  const deadline = Date.now() + Math.min(timeoutMs, maxResponseWaitMs);
                  for (;;) {
                    const left = deadline - Date.now();
                    const reply = yield* read(left);
                    if (!("pending" in reply))
                      return yield* checked(
                        "evaluate",
                        reply.status,
                        reply.json,
                        decoderOf(output),
                      );
                    if (left <= responseSliceMs) return yield* failure("evaluate");
                  }
                }),
              ),
            webmcp: {
              list: () => perform({ action: "webmcp-list" }, WebTools),
              call: (name, args, output) =>
                perform({ action: "webmcp-call", name, arguments: args }, decoderOf(output)),
            },
            evaluate,
            waitForSelector: (selector) => action({ action: "wait", selector }),
            click: (selector) => action({ action: "click", selector }),
            fill: (selector, text) => action({ action: "fill", selector, text }),
          };
          const use =
            typeof opened.url === "string" && parseUrl(opened.url)?.origin === site.origin
              ? fromPromise(run, "handler")(page)
              : Effect.fail(failure("origin"));
          const result = yield* Effect.exit(restore(use));
          ended.abort();
          const closed = yield* Effect.exit(
            call("close", {
              tabId,
              keepWarm: Exit.isSuccess(result) ? true : "reload",
            }).pipe(Effect.timeout("5 seconds")),
          );
          if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
          const confirmed =
            Exit.isSuccess(closed) && closed.value.ok === true && closed.value.tabId === tabId;
          const session = confirmed ? closed.value.session : undefined;
          return {
            result: result.value,
            session: session === "saved" || session === "pending" ? session : "unconfirmed",
          } as const;
        }),
      );
    }),
    { signal },
  );

const requestOf = ({ url, method, headers = {}, form, json, body }: BrowserRequest) => {
  const [type, content] =
    form !== undefined
      ? ["application/x-www-form-urlencoded", new URLSearchParams(form).toString()]
      : json !== undefined
        ? ["application/json", JSON.stringify(json)]
        : [undefined, body];
  return {
    url,
    method: method ?? (content === undefined ? "GET" : "POST"),
    headers: {
      ...(type ? { "content-type": type } : {}),
      ...Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
      ),
    },
    ...(content === undefined ? {} : { body: content }),
  };
};
const Stored = Schema.Struct({ saved: Schema.Boolean, value: Schema.optionalKey(Schema.String) });
const ask = <T>(
  { account }: ManagedBrowserSession,
  name: "browser_storage" | "browser_request",
  args: JsonObject,
  output: Schema.Decoder<T>,
) =>
  Effect.gen(function* () {
    const send = yield* connect(account, managedCallMs);
    const reply = yield* send("request", name, args);
    return yield* Schema.decodeUnknownEffect(output)(reply).pipe(
      Effect.mapError(() => failure("request")),
    );
  });
const direct = <T>(
  session: ManagedBrowserSession,
  request: BrowserRequest,
  output: Schema.Decoder<T>,
  binary: { readonly binary?: true } = {},
) =>
  Effect.gen(function* () {
    const { form, json, body } = request;
    if ([form, json, body].filter((value) => value !== undefined).length > 1)
      return yield* Effect.fail(new TypeError("Pass only one of form, json or body"));
    const { response } = yield* ask(
      session,
      "browser_request",
      { request: { ...requestOf(request), ...binary } },
      Schema.Struct({ response: output }),
    );
    return response;
  });

/**
 * Declare one website that Executor's managed browser can sign in to.
 *
 * Put `provider.many()` in an `app.accounts` slot. Pass the linked account and the call's `signal`
 * to each method. `fetch`, `fetchJson` and `fetchBinary` send one request with the profile's
 * cookies and open no page. `storage` reads one saved `localStorage` value. `withPage` runs a
 * handler on a page of the site. `withPageResult` also says whether the profile was saved.
 * `watcher` calls the app when an open page changes.
 *
 * The host tells the browser which app is calling, so an app reaches only its own profiles. Origin
 * checks do not restrict app code. Check the site before repeating a write.
 */
export const managedBrowserSession = (options: BrowserSite) => {
  const site = normalizeSite(options);
  const provider = managedProvider(site);
  const withPage = async <T>(
    session: ManagedBrowserSession,
    url: string,
    run: (page: ManagedBrowserPage) => Promise<T>,
  ): Promise<T> =>
    // oxlint-disable-next-line executor/authored-code-through-adapter -- runPage adapts the handler through fromPromise
    (await runPage(session, url, run)).result;
  const settle = <T, E>(
    { signal }: { readonly signal: AbortSignal },
    effect: Effect.Effect<T, E>,
  ) => Effect.runPromise(effect, { signal });
  /**
   * Send a request with the profile's cookies and no browser tab. Works while a viewer is open.
   * Follows redirects between approved hosts. Responses up to 3 MiB, untrusted.
   */
  const fetch = (session: ManagedBrowserSession, request: BrowserRequest) =>
    settle(session, direct(session, request, BrowserResponse));
  /** `fetch`, with the body as base64 of its exact bytes. Use it for a PDF, an image or a ZIP. */
  const fetchBinary = (session: ManagedBrowserSession, request: BrowserRequest) =>
    settle(session, direct(session, request, BrowserBinaryResponse, { binary: true }));
  /** `fetch`, with the body parsed and checked against `output`. */
  const fetchJson = <T>(
    session: ManagedBrowserSession,
    request: BrowserRequest,
    output: ValueSchema<T>,
  ): Promise<{ status: number; json: T }> =>
    settle(
      session,
      direct(session, request, BrowserResponse).pipe(
        Effect.flatMap(({ status, text }) =>
          checked("request", status, text, Schema.fromJsonString(decoderOf(output))),
        ),
      ),
    );
  /**
   * Read one `localStorage` value of the declared site, such as the token it signs requests with.
   * Uses the saved profile and opens the page only if nothing is saved yet. `fresh` always loads
   * the page again.
   */
  const storage = async (
    session: ManagedBrowserSession,
    key: string,
    { fresh = false }: { readonly fresh?: boolean } = {},
  ): Promise<string | undefined> => {
    if (!fresh) {
      // oxlint-disable-next-line executor/authored-code-through-adapter -- the managed browser service
      const saved = await settle(session, ask(session, "browser_storage", { key }, Stored));
      if (saved.saved) return saved.value;
    }
    // oxlint-disable-next-line executor/authored-code-through-adapter -- the managed page, with no app callback
    const [value] = await withPage(fresh ? { ...session, fresh } : session, site.url, (page) =>
      page.evaluate(
        "({ key }) => [localStorage.getItem(key)].filter((value) => value !== null)",
        { key },
        array(string()),
      ),
    );
    return value;
  };
  /** Register as an app-account webhook. Executor owns the callback destination and renews the Watcher. */
  const watcher = <Context extends { readonly signal: AbortSignal }, Slot extends string>(
    slot: Slot,
    sources: BrowserWatcherSources,
    handler: (context: Context, activity: BrowserActivity) => Promise<void>,
  ) => {
    if (!options.watchers) throw new TypeError("Declare watchers: true on this browser site");
    const call = <T>(
      input: HookInput,
      step: BrowserError["step"],
      method: string,
      args: JsonObject,
      decode: (value: JsonObject) => T,
    ) =>
      connect(input.account).pipe(
        Effect.flatMap((send) => send(step, method, args)),
        Effect.map(decode),
      );
    const keyOf = (secret: string) =>
      // oxlint-disable-next-line executor/authored-code-through-adapter -- crypto.subtle.digest
      Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode("executor-watcher-v1:" + secret)),
      ).pipe(
        Effect.map((bytes) =>
          Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join(""),
        ),
      );
    return {
      account: { app: slot },
      config: object({}),
      state: object({ executorBrowserWatcher: literal("v1") }),
      register: (ctx: Context, input: HookInput) =>
        settle(
          ctx,
          Effect.gen(function* () {
            const key = yield* keyOf(input.secret);
            yield* call(
              input,
              "open",
              "browser_subscribe",
              { sources: { ...sources }, hook: { subscription: input.subscriptionId, key } },
              (result) => {
                if (result.subscribed !== true) throw failure("open");
              },
            );
            return { executorBrowserWatcher: "v1" as const };
          }),
        ),
      unregister: (ctx: Context, input: HookInput) =>
        settle(
          ctx,
          call(
            input,
            "close",
            "browser_unsubscribe",
            { subscription: input.subscriptionId },
            (result) => {
              if (result.stopped !== true) throw failure("close");
            },
          ),
        ),
      handle: (ctx: Context, input: HookInput & { request: Request }) =>
        settle(
          ctx,
          Effect.gen(function* () {
            const refused = () => new Response(null, { status: 403 });
            const signature = input.request.headers.get("x-executor-watcher");
            if (input.request.method !== "POST" || !signature || !/^[a-f0-9]{64}$/u.test(signature))
              return refused();
            // oxlint-disable-next-line executor/authored-code-through-adapter -- Request.text
            const nonce = yield* Effect.promise(() => input.request.text());
            if (!/^[a-f0-9-]{36}$/u.test(nonce)) return refused();
            const encoder = new TextEncoder();
            const key = yield* keyOf(input.secret);
            // oxlint-disable-next-line executor/authored-code-through-adapter -- crypto.subtle.importKey and crypto.subtle.verify
            const valid = yield* Effect.promise(async () => {
              const mac = await crypto.subtle.importKey(
                "raw",
                encoder.encode(key),
                { name: "HMAC", hash: "SHA-256" },
                false,
                ["verify"],
              );
              return crypto.subtle.verify(
                "HMAC",
                mac,
                Uint8Array.from(signature.match(/../gu) ?? [], (pair) => parseInt(pair, 16)),
                encoder.encode(input.subscriptionId + "." + nonce),
              );
            });
            if (!valid) return refused();
            const args = { subscription: input.subscriptionId, nonce };
            const batch = yield* call(
              input,
              "open",
              "browser_signals",
              args,
              Schema.decodeUnknownSync(WatchBatch),
            );
            const snapshot = () =>
              settle(
                ctx,
                call(input, "open", "browser_observe_snapshot", args, (result) =>
                  Schema.decodeUnknownSync(Snapshot)(result.snapshot),
                ),
              );
            yield* fromPromise(handler, "webhook")(ctx, {
              ...batch,
              profileId: input.account.id,
              snapshot,
            });
            return new Response(null, { status: 204 });
          }),
        ),
    };
  };
  return {
    url: site.url,
    provider,
    fetch,
    fetchBinary,
    fetchJson,
    storage,
    withPage,
    withPageResult: runPage,
    watcher,
  };
};

type Managed = ReturnType<typeof managedBrowserSession>;
type SiteMutation<Slot extends string> = MutationContext<{
  app: { accounts: Record<Slot, ReturnType<Managed["provider"]["many"]>> };
}>;

/**
 * Mount a reviewed set of native site tools. Only app-authored descriptions and schemas
 * reach the catalog. Every call requires approval and an explicit linked profile.
 * Pass the app account slot as the last argument if it differs from `browser`.
 */
export const webmcpRouter = <Slot extends string = "browser">(
  browser: Managed,
  tools: Readonly<
    Record<
      string,
      {
        readonly name: string;
        readonly description: string;
        readonly input: ValueSchema<JsonObject>;
        readonly output: ValueSchema<unknown>;
      }
    >
  >,
  slot: Slot = "browser" as Slot,
) => {
  type BrowserMutation = SiteMutation<Slot>;
  const operations = Object.entries(tools).map(
    ([key, tool]) =>
      [
        key,
        mutation(
          {
            description: tool.description,
            approval: always(),
            input: object({ profileId: string(), arguments: tool.input }),
            output: tool.output,
          },
          async ({ app, signal }: BrowserMutation, input) => {
            const account = app.accounts[slot].find(
              (candidate) => candidate.id === input.profileId,
            );
            if (!account) throw failure("profile");
            return browser.withPage({ account, signal }, browser.url, (page) =>
              page.webmcp.call(tool.name, input.arguments, tool.output),
            );
          },
        ),
      ] as const,
  );
  return router<unknown, BrowserMutation>(Object.fromEntries(operations));
};
