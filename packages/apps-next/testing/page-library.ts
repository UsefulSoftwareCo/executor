/**
 * Drives `apps/page` and `apps/desktop` in a stand-in browser (a fake fetch,
 * EventSource, location and desktop bridge) and prints what it observed as
 * JSON. `e2e/tests/apps-next-page-library.spec.ts` runs it and checks the
 * observations. It runs this package's Effect 4.1.6, which the repository's
 * test runner (Effect 4.1.4) cannot.
 */
import { Chunk, Effect, Exit, Fiber, Option, Schema, Scope, Stream } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { Desktop, DesktopWindow, find, layer as desktopLayer } from "../src/desktop/index.ts";
import {
  Accounts,
  client,
  dataKey,
  pageHttpClient,
  Session,
  withDataKey,
} from "../src/page/index.ts";

const ORIGIN = "http://app.test";

class FakeEventSource {
  static open: Array<FakeEventSource> = [];
  readyState = 0;
  closed = false;
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  constructor(readonly url: string) {
    FakeEventSource.open.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string) {
    if (type === "open") this.readyState = 1;
    for (const listener of this.listeners.get(type) ?? []) listener({ type });
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

const requests: Array<{ method: string; url: string; body: string | null }> = [];
let notes: Array<{ id: string; body: string }> = [];
let sessionStatus = 200;
let reloads = 0;
const navigated: Array<string> = [];

const respond = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const body = request.method === "GET" ? null : await request.text();
  requests.push({ method: request.method, url: request.url, body });
  if (url.pathname === "/_executor/session") {
    return sessionStatus === 200
      ? respond(200, { user: { id: "u1", email: "a@b.c" }, organization: { id: "o1" } })
      : respond(sessionStatus, { _tag: "NotSignedIn" });
  }
  if (url.pathname === "/api/notes" && request.method === "GET") return respond(200, notes);
  if (url.pathname === "/api/notes" && request.method === "POST") {
    const note = {
      id: String(notes.length + 1),
      body: (JSON.parse(body!) as { body: string }).body,
    };
    notes.push(note);
    return respond(200, note);
  }
  return respond(404, null);
}) as typeof fetch;
Object.assign(globalThis, {
  EventSource: FakeEventSource,
  location: {
    origin: ORIGIN,
    pathname: "/inbox",
    search: "?q=1",
    reload: () => (reloads += 1),
    assign: (url: string) => navigated.push(url),
  },
});

const Note = Schema.Struct({ id: Schema.String, body: Schema.String });
class Notes extends HttpApiGroup.make("notes")
  .add(HttpApiEndpoint.get("list", "/api/notes", { success: Schema.Array(Note) }))
  .add(
    HttpApiEndpoint.post("add", "/api/notes", {
      payload: Schema.Struct({ body: Schema.String }),
      success: Note,
    }),
  ) {}
class Api extends HttpApi.make("notes").add(Notes) {}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const listGets = () =>
  requests.filter((r) => r.method === "GET" && r.url.endsWith("/api/notes")).length;
const tagOf = (exit: Exit.Exit<unknown, { readonly _tag: string }>) =>
  Exit.isFailure(exit)
    ? Option.getOrUndefined(Option.map(Exit.findErrorOption(exit), (e) => e._tag))
    : "Success";

const session = async () => {
  const signedIn = await Effect.runPromise(Session.current.pipe(Effect.provide(pageHttpClient)));
  const url = requests[0]?.url;
  sessionStatus = 401;
  const signedOut = tagOf(
    await Effect.runPromiseExit(Session.current.pipe(Effect.provide(pageHttpClient))),
  );
  sessionStatus = 502;
  const failed = tagOf(
    await Effect.runPromiseExit(Session.current.pipe(Effect.provide(pageHttpClient))),
  );
  sessionStatus = 200;
  return { user: signedIn.user.id, organization: signedIn.organization.id, url, signedOut, failed };
};

const refresh = async () => {
  requests.length = 0;
  notes = [{ id: "1", body: "first" }];
  FakeEventSource.open = [];
  const notesClient = client(Api);
  const list = notesClient.query("notes", "list", {});
  const stable = notesClient.query("notes", "list", {}) === list;
  const registry = AtomRegistry.make();
  const unmount = registry.mount(list);
  await settle();
  const counts: Array<number> = [listGets()];
  const streams = FakeEventSource.open.map((source) => source.url);
  const source = FakeEventSource.open[0]!;
  source.emit("open");
  notes.push({ id: "2", body: "second" });
  source.emit("change");
  await settle();
  counts.push(listGets());
  const shown = registry.get(list);
  const after = AsyncResult.isSuccess(shown) ? shown.value.map((note) => note.body) : [];
  source.emit("error");
  source.emit("open");
  await settle();
  counts.push(listGets());
  const add = notesClient.mutation("notes", "add");
  const unmountAdd = registry.mount(add);
  registry.set(add, { payload: { body: "typed" } });
  await settle();
  counts.push(listGets());
  const posted = requests.find((r) => r.method === "POST")?.body ?? null;
  source.emit("deployed");
  await settle();
  const reloadsAfterDeploy = reloads;
  unmountAdd();
  unmount();
  await settle();
  const closedOnUnmount = source.closed;
  registry.dispose();
  return { stable, streams, counts, after, posted, reloadsAfterDeploy, closedOnUnmount };
};

const closedForGood = async () => {
  FakeEventSource.open = [];
  const list = client(Api).query("notes", "list", {});
  const registry = AtomRegistry.make();
  const unmount = registry.mount(list);
  await settle();
  const source = FakeEventSource.open[0]!;
  source.close();
  source.emit("error");
  await settle();
  const stillShown = AsyncResult.isSuccess(registry.get(list));
  unmount();
  registry.dispose();
  return { stillShown };
};

const fakeWindow = (
  options: { readonly failUnregister?: number; readonly reject?: unknown } = {},
) => {
  const target = new EventTarget();
  const calls: Array<string> = [];
  let unregisterFailures = options.failUnregister ?? 0;
  let next = 0;
  const bridge = {
    version: 1,
    permission: async () => "granted" as const,
    requestPermission: async () => "granted" as const,
    setMenuBarTitle: async (text: string | null) => void calls.push(`title:${text}`),
    registerShortcut: async (accelerator: string) => {
      if (options.reject !== undefined) throw options.reject;
      calls.push(`register:${accelerator}`);
      return { id: `s${++next}` };
    },
    unregisterShortcut: async (id: string) => {
      if (unregisterFailures > 0) {
        unregisterFailures -= 1;
        throw { _tag: "DesktopInvalidInput", message: "busy" };
      }
      calls.push(`unregister:${id}`);
    },
    setFloating: async () => {},
    windowAction: async (action: string) => void calls.push(`window:${action}`),
    openWindow: async () => {},
    setBadge: async (count: number | null) => void calls.push(`badge:${count}`),
    systemAudio: async () => {
      throw { _tag: "DesktopUnavailable" };
    },
  };
  const host = Object.assign(target, { __executorDesktop: bridge });
  const press = (id: string) =>
    target.dispatchEvent(new CustomEvent("executor:desktop-shortcut", { detail: { id } }));
  return { host, calls, press };
};

const inWindow =
  (host: unknown) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, DesktopWindow, host);

const desktop = async () => {
  const inTab = Option.isSome(await Effect.runPromise(find.pipe(inWindow(new EventTarget()))));
  const layerInTab = Option.isSome(
    await Effect.runPromise(
      Effect.serviceOption(Desktop).pipe(Effect.provide(desktopLayer), inWindow(new EventTarget())),
    ),
  );
  const other = fakeWindow();
  (other.host.__executorDesktop as { version: number }).version = 2;
  const otherVersion = Option.isSome(await Effect.runPromise(find.pipe(inWindow(other.host))));

  const viaLayer = fakeWindow();
  await Effect.runPromise(
    Effect.gen(function* () {
      const found = yield* Effect.serviceOption(Desktop);
      if (Option.isNone(found)) return;
      yield* found.value.badge.set(3);
      yield* found.value.window.focus;
    }).pipe(Effect.provide(desktopLayer), inWindow(viaLayer.host)),
  );

  const shortcuts = fakeWindow();
  const service = Option.getOrThrow(await Effect.runPromise(find.pipe(inWindow(shortcuts.host))));
  const scope = Effect.runSync(Scope.make());
  const presses = await Effect.runPromise(
    Scope.provide(service.shortcut("CommandOrControl+K"), scope),
  );
  await Effect.runPromise(Scope.provide(service.shortcut("CommandOrControl+J"), scope));
  const collected = Effect.runFork(Stream.runCollect(Stream.take(presses, 2)));
  shortcuts.press("s1");
  shortcuts.press("s2");
  shortcuts.press("s1");
  const pressCount = Chunk.size(Chunk.fromIterable(await Effect.runPromise(Fiber.join(collected))));
  await Effect.runPromise(Scope.close(scope, Exit.void));

  const retried = fakeWindow({ failUnregister: 2 });
  const retrying = Option.getOrThrow(await Effect.runPromise(find.pipe(inWindow(retried.host))));
  await Effect.runPromise(Effect.scoped(Effect.asVoid(retrying.shortcut("F5"))));

  const taken = fakeWindow({ reject: { _tag: "ShortcutTaken", accelerator: "F5" } });
  const refusing = Option.getOrThrow(await Effect.runPromise(find.pipe(inWindow(taken.host))));
  const takenTag = (await Effect.runPromise(Effect.flip(Effect.scoped(refusing.shortcut("F5")))))
    ._tag;
  const unsupportedTag = (await Effect.runPromise(Effect.flip(refusing.systemAudio)))._tag;

  const focus = fakeWindow();
  const watching = Option.getOrThrow(await Effect.runPromise(find.pipe(inWindow(focus.host))));
  const fiber = Effect.runFork(Stream.runCollect(Stream.take(watching.window.events, 2)));
  await settle();
  for (const type of ["blur", "ignored", "focus"]) {
    focus.host.dispatchEvent(new CustomEvent("executor:desktop-window", { detail: { type } }));
  }
  const windowEvents = [...(await Effect.runPromise(Fiber.join(fiber)))];

  return {
    inTab,
    layerInTab,
    otherVersion,
    layerCalls: viaLayer.calls,
    pressCount,
    shortcutCalls: shortcuts.calls,
    retriedCalls: retried.calls,
    takenTag,
    unsupportedTag,
    windowEvents,
  };
};

const observed = {
  dataKeys: {
    none: withDataKey(undefined),
    list: withDataKey(["mine"]),
    record: withDataKey({ mine: [1] }),
    dataKey,
  },
  session: await session(),
  refresh: await refresh(),
  closedForGood: await closedForGood(),
  link: await Effect.runPromise(Accounts.link("github")).then(() => navigated),
  desktop: await desktop(),
};
console.log(JSON.stringify(observed));
