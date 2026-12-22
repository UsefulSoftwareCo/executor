/**
 * Browser-backed tools: Executor Browse beside Local Executor, or the browser the host manages.
 * Only trusted apps should receive a browser account.
 */
import { normalizeSite, type BrowserSite } from "./contracts/browser.ts";
import { Effect, Exit, Schema } from "effect";
import {
  literal,
  mutation,
  router,
  type MutationContext,
  bearer,
  defineProvider,
  object,
  plain,
  secrets,
  string,
  type AccountOf,
  type AccountRequest,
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
import type { AccountId, JsonObject } from "./contracts/schema.ts";
import { parseUrl } from "@executor-js/utils/url";

/** A failed browser step. Never includes page content, credentials or upstream errors. */
export class BrowserError extends Schema.TaggedError<BrowserError>()("BrowserError", {
  step: Schema.Literals(["connect", "open", "origin", "evaluate", "close"]),
  /** Present when the host's managed browser failed, not the local companion. */
  managed: Schema.optionalKey(Schema.Literal(true)),
  /** Present when other calls or an open viewer kept the managed profile in use. */
  busy: Schema.optionalKey(Schema.Literal(true)),
}) {
  override get message() {
    if (this.busy)
      return "This browser profile is still in use. Close its browser window or wait for other calls to finish, then try again.";
    if (this.managed && (this.step === "evaluate" || this.step === "close"))
      return "The browser could not confirm the outcome. Check the site before repeating an action.";
    return this.managed
      ? `Executor's managed browser failed at ${this.step}. Check the browser account and try again.`
      : `Executor Browse failed at ${this.step}. Check the local companion, identity and site session.`;
  }
}

const providerAt = (host: string) =>
  defineProvider({
    name: "Executor Browse",
    hosts: [host],
    auth: {
      token: secrets({
        label: "Scoped browser access",
        guide:
          "Run Executor Browse on the same computer as Local Executor. Use a dedicated identity and a token restricted to that identity. A connected app can control its signed-in sites. Never enter the daemon control token.",
        fields: object({
          identity: plain(
            string({
              title: "Identity ID",
              minLength: 1,
              description: "The identity ID shown by sq identities.",
            }),
          ),
          token: string({
            title: "Agent token",
            minLength: 1,
            description: "Create a scoped token in Agent Access.",
          }),
        }),
        request: ({ token }) => bearer(token),
      }),
    },
  });

/**
 * A name reserved for the host. It never resolves: the host's outbound network answers it with
 * its managed browser and tells that browser which app is calling, which app code cannot set.
 */
const managedHost = "browser.executor.invalid";

const managedProvider = (site: ReturnType<typeof normalizeSite>) =>
  defineProvider({
    name: "Browser profile",
    hosts: [managedHost],
    browser: site,
    auth: {
      token: secrets({
        label: "Sign in with browser",
        guide:
          "Create a profile and sign in. Everyone with access to this app can use the linked session.",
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

/** The account selected for this user and the host's cancellation signal. */
export interface BrowserSession {
  readonly account: AccountOf<ReturnType<typeof providerAt>>;
  readonly signal: AbortSignal;
}

/** The managed browser account selected for this user and the host's cancellation signal. */
export interface ManagedBrowserSession {
  /** Collect bounded same-origin fetch/XHR metadata for this tab, starting before navigation. */
  readonly observeNetwork?: boolean;
  readonly inspection?: JsonObject;
  readonly account: AccountOf<ReturnType<typeof managedProvider>>;
  readonly signal: AbortSignal;
}

/** A fresh headless tab. Scripts run in the page and must treat its contents as untrusted. */
export interface BrowserPage {
  /** Wait up to five seconds for a matching element in the current document. */
  readonly waitForSelector: (selector: string) => Promise<true>;
  /** Click exactly one match. Managed sessions wait for Playwright actionability. */
  readonly click: (selector: string) => Promise<true>;
  /** Fill one text field. Managed sessions use Playwright fill. */
  readonly fill: (selector: string, text: string) => Promise<true>;
  /** Evaluate a fixed JavaScript function expression with JSON data and validate the returned value. */
  readonly evaluate: <T>(script: string, args: JsonObject, output: ValueSchema<T>) => Promise<T>;
}

/** Only activity signals are returned. Paths are exact, same-origin and exclude query strings. */
export interface BrowserWatcherSources {
  readonly notifications?: boolean;
  readonly selector?: string;
  readonly responsePath?: string;
  readonly socketPath?: string;
}
const WatchBatch = Schema.Struct({
  cursor: Schema.String,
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

const Snapshot = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({ role: Schema.String, name: Schema.String, selector: Schema.String }),
  ),
  truncated: Schema.Boolean,
});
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
  entries: Schema.Array(
    Schema.Struct({
      method: Schema.String,
      path: Schema.String,
      query: Schema.Array(Schema.String),
      status: Schema.Number,
      type: Schema.String,
      resource: Schema.Literals(["xhr", "fetch"]),
      count: Schema.Number,
    }),
  ),
  dropped: Schema.Number,
  observations: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        entry: Schema.Number,
        step: Schema.optionalKey(Schema.Number),
        timing: Schema.Literals(["initial", "during", "nearby", "background"]),
        concurrent: Schema.Boolean,
        delayed: Schema.Boolean,
        candidate: Schema.optionalKey(
          Schema.Struct({
            method: Schema.Literal("GET"),
            path: Schema.String,
            parameters: Schema.Array(
              Schema.Struct({ key: Schema.String, inputFromStep: Schema.Number }),
            ),
          }),
        ),
      }),
    ),
  ),
  detail: Schema.optionalKey(Schema.Json),
});
const WebTools = Schema.Struct({
  supported: Schema.Boolean,
  tools: Schema.Array(
    Schema.Struct({ name: Schema.String, description: Schema.String, inputSchema: Schema.Json }),
  ),
});

const Batch = Schema.Struct({
  failed: Schema.optionalKey(Schema.Int),
  refused: Schema.optionalKey(Schema.Boolean),
});
const responseSliceMs = 9000;
const maxResponseWaitMs = 60_000;
const ResponseWait = Schema.Union([
  Schema.Struct({ pending: Schema.Literal(true) }),
  Schema.Struct({ status: Schema.Number, json: Schema.Json }),
]);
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
export interface ManagedBrowserPage extends BrowserPage {
  /** Run up to 25 ordered interactions once. Stops at the first failed step (zero-based). */
  readonly steps: (
    steps: readonly import("./implementation/browser-exploration.ts").BrowserStep[],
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
  readonly network: { readonly list: () => Promise<typeof Network.Type> };
  /** Same-origin JSON request. No credential headers, caller-controlled origins or redirects. */
  readonly fetchJson: <T>(
    request: {
      readonly path: string;
      readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      readonly body?: Schema.Json;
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

/** Covers waiting for the profile and then opening it. The host bounds both. */
const managedCallMs = 90_000;

const Opened = Schema.Struct({ tabId: Schema.NonEmptyString });
const Evaluated = Schema.Struct({
  value: Schema.Struct({ matched: Schema.Boolean, data: Schema.optionalKey(Schema.Json) }),
});

const waitForElement = `({ selector }) => new Promise(resolve => {
  if (document.querySelector(selector)) return resolve(true);
  const observer = new MutationObserver(() => {
    if (document.querySelector(selector)) finish(true);
  });
  const timer = setTimeout(() => finish(false), 5000);
  function finish(found) {
    observer.disconnect();
    clearTimeout(timer);
    resolve(found);
  }
  observer.observe(document, { attributes: true, childList: true, subtree: true });
})`;

const singleElement = `({selector, text}) => {
  const elements = document.querySelectorAll(selector);
  if (elements.length !== 1 || elements[0].matches(":disabled")) return false;
  const element = elements[0];
  if (text === undefined) {
    element.click();
  } else {
    if (!element.matches("textarea, input:is([type=text], [type=search], [type=email], [type=url], [type=tel], :not([type]))") || element.readOnly) return false;
    element.value = text;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return true;
}`;

/** What either browser needs of a selected account: its ID and the headers carrying its token. */
interface BrowserAccount {
  readonly id: AccountId;
  readonly headers: AccountRequest["headers"];
}

type WithPage<Session, Page extends BrowserPage = BrowserPage> = <T>(
  session: Session,
  url: string,
  run: (page: Page) => Promise<T>,
) => Promise<T>;

/**
 * Open one tab at `url` for `run` and close it however `run` ends. `identityOf` names the
 * identity every call asks for and every answer must report.
 */
const pagesAt =
  <
    Session extends {
      readonly account: BrowserAccount;
      readonly signal: AbortSignal;
      readonly observeNetwork?: boolean;
      readonly inspection?: JsonObject;
    },
  >(
    endpoint: string,
    identityOf: (account: Session["account"]) => string,
    failure: (step: BrowserError["step"], busy?: boolean) => BrowserError,
    managed = false,
  ) =>
  <T>(
    { account, signal, observeNetwork, inspection }: Session,
    url: string,
    run: (page: ManagedBrowserPage) => Promise<T>,
  ): Promise<{ result: T; session: "saved" | "pending" | "unconfirmed" }> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const site = parseUrl(url);
        if (!site) return yield* failure("origin");
        if (site.protocol !== "https:" || site.username || site.password)
          return yield* failure("origin");
        const identity = identityOf(account);
        if (!identity.trim() || identity.trim() !== identity) return yield* failure("connect");
        const client = yield* mcpClientEffect({
          url: endpoint,
          headers: account.headers(),
          accountId: account.id,
          ...(managed ? { timeoutMs: managedCallMs } : {}),
        });
        const call = (step: "open" | "evaluate" | "close", input: JsonObject) =>
          Effect.gen(function* () {
            const name =
              step === "evaluate"
                ? managed && input.action
                  ? "browser_action"
                  : "browser_eval"
                : `browser_${step}_tab`;
            const result = yield* client.call(name, { ...input, identity, target: "headless" }, {});
            if (result.isError || !result.structuredContent)
              return yield* failure(step, result.structuredContent?.busy === true);
            return result.structuredContent;
          });

        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const opened = yield* call("open", {
              url: site.href,
              ...(managed && observeNetwork
                ? { observeNetwork: true, ...(inspection ? { inspection } : {}) }
                : {}),
            });
            if (!Schema.is(Opened)(opened)) return yield* failure("open");
            const { tabId } = opened;
            const ended = new AbortController();
            const live = AbortSignal.any([signal, ended.signal]);
            const evaluate: BrowserPage["evaluate"] = (script, args, output) =>
              ended.signal.aborted
                ? Promise.reject(failure("evaluate"))
                : Effect.runPromise(
                    Effect.gen(function* () {
                      const data = JSON.stringify(JSON.stringify(args));
                      const expression = `(async () => location.origin === ${JSON.stringify(site.origin)} ? {matched:true,data:await (${script})(JSON.parse(${data}))} : {matched:false})()`;
                      const response = yield* call("evaluate", { tabId, expression });
                      if (!Schema.is(Evaluated)(response)) return yield* failure("evaluate");
                      if (
                        response.tabId !== tabId ||
                        response.vaultId !== identity ||
                        response.target !== "headless" ||
                        !response.value.matched
                      )
                        return yield* failure("origin");
                      return yield* Schema.decodeUnknownEffect(decoderOf(output))(
                        response.value.data,
                      ).pipe(Effect.mapError(() => failure("evaluate")));
                    }),
                    { signal: live },
                  );
            const performing = <T>(input: JsonObject, decoder: Schema.Decoder<T>) =>
              Effect.gen(function* () {
                if (!managed || ended.signal.aborted) return yield* failure("evaluate");
                const result = yield* call("evaluate", { tabId, ...input });
                if (
                  result.ok !== true ||
                  result.tabId !== tabId ||
                  result.vaultId !== identity ||
                  result.target !== "headless"
                )
                  return yield* failure("evaluate");
                return yield* Schema.decodeUnknownEffect(decoder)(
                  result.value === undefined &&
                    (input.action === "click" || input.action === "fill" || input.action === "wait")
                    ? result.ok
                    : result.value,
                ).pipe(Effect.mapError(() => failure("evaluate")));
              });
            const perform = <T>(input: JsonObject, decoder: Schema.Decoder<T>): Promise<T> =>
              Effect.runPromise(performing(input, decoder), { signal: live });
            const action = (input: JsonObject) => perform(input, Schema.Literal(true));
            const page: ManagedBrowserPage = {
              steps: (steps) =>
                perform({ action: "steps", steps: steps.map((step) => ({ ...step })) }, Batch),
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
              fetchJson: ({ path, method = "GET", body }, output) =>
                perform(
                  { action: "fetch", path, method, ...(body === undefined ? {} : { body }) },
                  Schema.Struct({ status: Schema.Number, json: decoderOf(output) }),
                ),
              waitForResponse: ({ timeoutMs = 15_000, ...match }, output, trigger) =>
                Effect.runPromise(
                  Effect.gen(function* () {
                    const wait = yield* performing(
                      { action: "response-start", match: { ...match } },
                      Schema.String,
                    );
                    yield* fromPromise(trigger, "handler")();
                    const deadline = Date.now() + Math.min(timeoutMs, maxResponseWaitMs);
                    for (;;) {
                      const ms = Math.min(responseSliceMs, Math.max(0, deadline - Date.now()));
                      const reply = yield* performing(
                        { action: "response-read", wait, ms },
                        ResponseWait,
                      );
                      if (!("pending" in reply)) {
                        const json = yield* Schema.decodeUnknownEffect(decoderOf(output))(
                          reply.json,
                        ).pipe(Effect.mapError(() => failure("evaluate")));
                        return { status: reply.status, json };
                      }
                      if (Date.now() >= deadline) return yield* failure("evaluate");
                    }
                  }),
                  { signal: live },
                ),
              webmcp: {
                list: () => perform({ action: "webmcp-list" }, WebTools),
                call: (name, args, output) =>
                  perform({ action: "webmcp-call", name, arguments: args }, decoderOf(output)),
              },
              evaluate,
              waitForSelector: (selector) =>
                managed
                  ? action({ action: "wait", selector })
                  : evaluate(waitForElement, { selector }, literal(true)),
              click: (selector) =>
                managed
                  ? action({ action: "click", selector })
                  : evaluate(singleElement, { selector }, literal(true)),
              fill: (selector, text) =>
                managed
                  ? action({ action: "fill", selector, text })
                  : evaluate(singleElement, { selector, text }, literal(true)),
            };
            const use =
              opened.target === "headless" &&
              opened.vaultId === identity &&
              typeof opened.url === "string" &&
              parseUrl(opened.url)?.origin === site.origin
                ? fromPromise(run, "handler")(page)
                : Effect.fail(failure("origin"));
            const result = yield* Effect.exit(restore(use));
            ended.abort();
            const closed = yield* Effect.exit(
              call("close", {
                tabId,
                ...(managed ? { keepWarm: Exit.isSuccess(result) ? true : "reload" } : {}),
              }).pipe(Effect.timeout("5 seconds")),
            );
            if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
            const confirmed =
              Exit.isSuccess(closed) && closed.value.ok === true && closed.value.tabId === tabId;
            if (!confirmed && !managed) return yield* failure("close");
            const session = !confirmed
              ? "unconfirmed"
              : closed.value.session === "saved" || closed.value.session === "pending"
                ? closed.value.session
                : "unconfirmed";
            return { result: result.value, session } as const;
          }),
        );
      }),
      { signal },
    );

/**
 * Declare an Executor Browse account and open isolated tabs for site tools. The companion's
 * port is fixed in trusted app source. Use 7520 for the desktop companion. Tabs share the
 * selected identity's cookies. Origin checks guard scripts, not network traffic or app code.
 */
export const browserSession = (port = 7543) => {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new BrowserError({ step: "connect" });
  const host = `127.0.0.1:${port}`;
  const provider = providerAt(host);
  const execute = pagesAt<BrowserSession>(
    `http://${host}/mcp`,
    (account) => account.fields.identity,
    (step) => new BrowserError({ step }),
  );
  const withPage: WithPage<BrowserSession> = async (session, url, run) =>
    // oxlint-disable-next-line executor/authored-code-through-adapter -- pagesAt adapts the handler through fromPromise
    (await execute(session, url, run)).result;
  return { provider, withPage };
};

/**
 * Use withPageResult to receive the handler result and session status separately. Check the site
 * before retrying any side effect if persistence is pending or unconfirmed.
 * For shared profiles declare the site with url and use provider.many()
 * under app.accounts and choose a linked account by ID for each call.
 * Declare an account for the browser the host manages and open isolated tabs for site tools,
 * for hosts with no local companion. The account holds only a token: the host says which app
 * is calling, so an app can name no identity and reaches only its own tabs. Pages behave as
 * `browserSession` pages do. Origin checks guard scripts, not network traffic or app code.
 */
export const managedBrowserSession = (options: BrowserSite) => {
  const site = normalizeSite(options);
  const provider = managedProvider(site);
  const withPageResult = pagesAt<ManagedBrowserSession>(
    `https://${managedHost}/mcp`,
    () => "managed",
    (step, busy) => new BrowserError({ step, managed: true, ...(busy ? { busy } : {}) }),
    true,
  );
  const withPage: WithPage<ManagedBrowserSession, ManagedBrowserPage> = async (session, url, run) =>
    // oxlint-disable-next-line executor/authored-code-through-adapter -- pagesAt adapts the handler through fromPromise
    (await withPageResult(session, url, run)).result;
  const requestInspection = (
    { account, signal }: ManagedBrowserSession,
    url: string,
    scope: JsonObject,
  ) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* mcpClientEffect({
          url: `https://${managedHost}/mcp`,
          headers: account.headers(),
          accountId: account.id,
        });
        const reply = yield* client.call(
          "browser_request_inspection",
          { url, scope, identity: "managed", target: "headless" },
          {},
        );
        const ticket = reply.structuredContent?.ticket;
        if (reply.isError || typeof ticket !== "string")
          return yield* new BrowserError({ step: "open", managed: true });
        return { ticket };
      }),
      { signal },
    );
  const watcherEffect = <T>(
    account: ManagedBrowserSession["account"],
    decode: (value: JsonObject) => T,
    name: string,
    input: JsonObject,
  ) =>
    Effect.gen(function* () {
      if (!options.watchers) return yield* new BrowserError({ step: "open", managed: true });
      const client = yield* mcpClientEffect({
        url: `https://${managedHost}/mcp`,
        headers: account.headers(),
        accountId: account.id,
      });
      const reply = yield* client.call(
        name,
        { ...input, identity: "managed", target: "headless" },
        {},
      );
      const result = reply.structuredContent;
      if (reply.isError || !result || result.vaultId !== "managed" || result.target !== "headless")
        return yield* new BrowserError({ step: "open", managed: true });
      return decode(result);
    });
  const watcherCall = <T>(
    { account, signal }: ManagedBrowserSession,
    decode: (value: JsonObject) => T,
    name: string,
    input: JsonObject,
  ) => Effect.runPromise(watcherEffect(account, decode, name, input), { signal });
  /** Start or renew the profile's Watcher. Pass the previous cursor to get new signals. Reconcile site state on gaps. */
  const watch = (
    session: ManagedBrowserSession,
    sources: BrowserWatcherSources,
    after?: string,
  ): Promise<BrowserWatchBatch> =>
    watcherCall(
      session,
      (result) => {
        if (!Schema.is(WatchBatch)(result))
          throw new BrowserError({ step: "evaluate", managed: true });
        return { cursor: result.cursor, gap: result.gap, events: result.events };
      },
      "browser_watch",
      { sources: { ...sources }, ...(after !== undefined ? { after } : {}) },
    );
  /** Stop background observation without closing a viewer or a tool tab. */
  const unwatch = (session: ManagedBrowserSession) =>
    watcherCall(
      session,
      (result) => {
        if (result.stopped !== true) throw new BrowserError({ step: "close", managed: true });
      },
      "browser_unwatch",
      {},
    );
  /** Register as an app-account webhook. Executor owns the callback destination and renews the Watcher. */
  const watcher = <Context extends { readonly signal: AbortSignal }, Slot extends string>(
    slot: Slot,
    sources: BrowserWatcherSources,
    handler: (context: Context, activity: BrowserActivity) => Promise<void>,
  ) => {
    if (!options.watchers) throw new TypeError("Declare watchers: true on this browser site");
    const call = <T>(
      input: HookInput,
      method: string,
      args: JsonObject,
      decode: (value: JsonObject) => T,
    ) => watcherEffect(input.account, decode, method, args);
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
        Effect.runPromise(
          Effect.gen(function* () {
            const key = yield* keyOf(input.secret);
            yield* call(
              input,
              "browser_subscribe",
              { sources: { ...sources }, hook: { subscription: input.subscriptionId, key } },
              (result) => {
                if (result.subscribed !== true)
                  throw new BrowserError({ step: "open", managed: true });
              },
            );
            return { executorBrowserWatcher: "v1" as const };
          }),
          { signal: ctx.signal },
        ),
      unregister: (ctx: Context, input: HookInput) =>
        Effect.runPromise(
          call(input, "browser_unsubscribe", { subscription: input.subscriptionId }, (result) => {
            if (result.stopped !== true) throw new BrowserError({ step: "close", managed: true });
          }),
          { signal: ctx.signal },
        ),
      handle: (ctx: Context, input: HookInput & { request: Request }) =>
        Effect.runPromise(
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
              "browser_signals",
              args,
              Schema.decodeUnknownSync(WatchBatch),
            );
            const snapshot = () =>
              Effect.runPromise(
                call(input, "browser_observe_snapshot", args, (result) =>
                  Schema.decodeUnknownSync(Snapshot)(result.snapshot),
                ),
                { signal: ctx.signal },
              );
            yield* fromPromise(handler, "webhook")(ctx, {
              ...batch,
              profileId: input.account.id,
              snapshot,
            });
            return new Response(null, { status: 204 });
          }),
          { signal: ctx.signal },
        ),
    };
  };
  return {
    url: site.url,
    provider,
    withPage,
    withPageResult,
    requestInspection,
    watch,
    unwatch,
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
            if (!account) throw new BrowserError({ step: "connect", managed: true });
            return browser.withPage({ account, signal }, browser.url, (page) =>
              page.webmcp.call(tool.name, input.arguments, tool.output),
            );
          },
        ),
      ] as const,
  );
  return router<unknown, BrowserMutation>(Object.fromEntries(operations));
};
