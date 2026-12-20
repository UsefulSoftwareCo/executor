import { Cause, Effect, Exit, Layer, Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { Atom } from "effect/reactivity";
import { EventSourceImpl, type EventSourceLike } from "../page/Changes.ts";
import { PageOrigin } from "../page/http.ts";
import { CHANGE_EVENT, CHANGES_PATH, SESSION_PATH } from "../page/paths.ts";
import type { PreviewConfig } from "./config.ts";
import { SQLITE_GLOBAL } from "./entry.ts";
import { make, PREVIEW_ORIGIN, type Migration, type PreviewApp } from "./runtime.ts";
import type { Sqlite3Static } from "./SqliteWasm.ts";

/** Messages between the preview and the page that embeds it. */
export type PreviewMessage =
  | { readonly type: "apps-preview:reset" }
  | { readonly type: "apps-preview:ready"; readonly bootMs: number }
  | { readonly type: "apps-preview:reset-done"; readonly ms: number }
  | { readonly type: "apps-preview:error"; readonly message: string };

export interface BootOptions {
  /** The app's `index.ts` module, or its `app` Layer. */
  readonly app: unknown;
  readonly config: PreviewConfig<unknown, unknown>;
  readonly migrations: Readonly<Record<string, Migration>>;
  /**
   * Loads SQLite WASM. Default: the loader the shared `/_preview/sqlite3.js` script left on
   * `globalThis`; a bundle of its own passes `() => import("@sqlite.org/sqlite-wasm").then((m) => m.default())`.
   */
  readonly sqlite?: (() => Promise<Sqlite3Static>) | undefined;
  /** Show the "Reset demo" button. Default `true`. */
  readonly toolbar?: boolean | undefined;
}

export interface BootedPreview {
  /** Back to the seeded state. Resolves with how long it took, in milliseconds. */
  readonly reset: () => Promise<number>;
  readonly ready: () => Promise<PreviewApp>;
}

const post = (message: PreviewMessage) => {
  if (window.parent !== window) window.parent.postMessage(message, "*");
};

const sqliteLoader = (given: BootOptions["sqlite"]): (() => Promise<Sqlite3Static>) => {
  if (given !== undefined) return given;
  const shared = (globalThis as Record<string, unknown>)[SQLITE_GLOBAL];
  if (typeof shared === "function") return shared as () => Promise<Sqlite3Static>;
  return () =>
    Promise.reject(
      new Error(
        "SQLite WASM is not loaded: the preview page loads /_preview/sqlite3.js before preview.js.",
      ),
    );
};

const streams = new Set<PreviewChanges>();

class PreviewChanges implements EventSourceLike {
  readyState = 0;
  readonly #listeners = new Map<string, Set<(event: unknown) => void>>();
  constructor(readonly url: string) {
    streams.add(this);
    queueMicrotask(() => {
      if (this.readyState === 2) return;
      this.readyState = 1;
      this.dispatch("open");
    });
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    const known = this.#listeners.get(type) ?? new Set();
    known.add(listener);
    this.#listeners.set(type, known);
  }
  dispatch(type: string) {
    for (const listener of this.#listeners.get(type) ?? []) listener({ type, data: "" });
  }
  close() {
    this.readyState = 2;
    streams.delete(this);
  }
}

const changed = () => {
  for (const stream of streams) stream.dispatch(CHANGE_EVENT);
};

const resetButton = (reset: () => Promise<number>) => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Reset demo";
  button.title = "Start again from the demo data";
  button.setAttribute("data-apps-preview", "reset");
  button.style.cssText = [
    "position:fixed",
    "right:14px",
    "bottom:14px",
    "z-index:2147483647",
    "padding:6px 12px",
    "border-radius:999px",
    "border:1px solid rgba(255,255,255,0.14)",
    "background:rgba(30,31,38,0.88)",
    "color:#d6d8e0",
    "font:500 12px/1.2 system-ui,sans-serif",
    "cursor:pointer",
    "box-shadow:0 4px 16px rgba(0,0,0,0.3)",
    "opacity:0.85",
  ].join(";");
  button.addEventListener("click", () => {
    button.disabled = true;
    void reset().finally(() => {
      button.disabled = false;
    });
  });
  document.body.appendChild(button);
};

/**
 * Run the app and its page in this tab, with no Executor and no network: the page's requests go
 * to the app in-process, through the Effect services `apps/page` reads (`FetchHttpClient.Fetch`,
 * `PageOrigin`, `Changes.EventSourceImpl`), so nothing global is patched. Call it before the
 * page's own module runs.
 */
export const boot = (options: BootOptions): BootedPreview => {
  const started = performance.now();
  const loadSqlite = sqliteLoader(options.sqlite);
  let sqlite3: Promise<Sqlite3Static> | undefined;
  const start = async () => {
    const scope = Scope.makeUnsafe();
    sqlite3 ??= loadSqlite();
    const exit = await Effect.runPromiseExit(
      make((options.app as { readonly app?: unknown }).app ?? options.app, {
        config: options.config,
        migrations: options.migrations,
        sqlite3: await sqlite3,
        onChanged: changed,
        appUrl: PREVIEW_ORIGIN,
      }).pipe(Scope.provide(scope)),
    );
    if (Exit.isFailure(exit)) {
      await Effect.runPromise(Scope.close(scope, exit));
      throw new Error(`The preview could not start:\n${Cause.pretty(exit.cause)}`);
    }
    return {
      app: exit.value,
      close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
    };
  };
  let current = start();
  current.then(
    () => post({ type: "apps-preview:ready", bootMs: Math.round(performance.now() - started) }),
    (error: unknown) => {
      console.error(error);
      post({ type: "apps-preview:error", message: String(error) });
    },
  );

  const session = () =>
    current.then(
      ({ app }) =>
        new Response(JSON.stringify(app.session), {
          headers: { "content-type": "application/json" },
        }),
    );
  const previewFetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input instanceof URL ? input.href : input, init);
    const url = new URL(request.url);
    if (url.origin !== PREVIEW_ORIGIN)
      throw new TypeError(`This preview runs offline: ${url.origin} is not reachable from it.`);
    if (url.pathname === SESSION_PATH) return session();
    if (url.pathname === CHANGES_PATH) return new Response(null, { status: 204 });
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : await request.arrayBuffer();
    const { app } = await current;
    return app.fetch(
      new Request(url.href, {
        method: request.method,
        headers: request.headers,
        signal: request.signal,
        ...(body === undefined ? {} : { body }),
      }),
    );
  };

  Atom.runtime.addGlobalLayer(
    Layer.mergeAll(
      Layer.succeed(FetchHttpClient.Fetch, previewFetch),
      Layer.succeed(PageOrigin, PREVIEW_ORIGIN),
      Layer.succeed(EventSourceImpl, PreviewChanges),
    ),
  );

  let resetting: Promise<number> | undefined;
  const reset = () =>
    (resetting ??= (async () => {
      const began = performance.now();
      const previous = current;
      current = start();
      await (await previous.catch(() => undefined))?.close();
      await current;
      if (location.hash !== "") history.replaceState(null, "", location.pathname + location.search);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      changed();
      return Math.round(performance.now() - began);
    })().finally(() => {
      resetting = undefined;
    }));

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const data = event.data as Partial<PreviewMessage> | null;
    if (data?.type !== "apps-preview:reset") return;
    reset().then(
      (ms) => post({ type: "apps-preview:reset-done", ms }),
      (error: unknown) => post({ type: "apps-preview:error", message: String(error) }),
    );
  });

  if (options.toolbar !== false) {
    if (document.body === null)
      document.addEventListener("DOMContentLoaded", () => resetButton(reset), { once: true });
    else resetButton(reset);
  }

  return { reset, ready: () => current.then(({ app }) => app) };
};
