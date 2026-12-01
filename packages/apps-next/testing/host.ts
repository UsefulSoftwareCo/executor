/**
 * A stub app host for workerd: the smallest thing that implements the host
 * side of `contract.ts`. One supervising Durable Object per app holds the
 * alarm and runs the app's `App` class as a facet loaded with Worker Loader.
 *
 * Routes:
 * - `/__host/<method>`: call the app's `migrate`, `describe`, `wake`, `settle` or `cleanup`.
 * - `/__host/events-taken?through=<seq>`: acknowledge the app's events up to `seq`.
 * - `/__host/state`: the armed alarm, the log of alarms, telemetry counts, the events dropped.
 * - `/__host/evict`: abort the facet (drops the app's isolate state).
 * - anything else: forwarded to the app's `fetch`. A `x-test-user` header
 *   becomes the identity header; an identity header from outside is removed.
 */
import { DurableObject, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
import {
  type AccountCredential,
  type AccountEvent,
  type AccountOwnerEntry,
  type AccountRef,
  type AppEntrypoint,
  type AppEnv,
  type AppObject,
  type CallerIdentity,
  CALL_HEADER,
  CONTRACT_VERSION,
  type FileInfo,
  IDENTITY_HEADER,
  type Result,
  type Settled,
  type TelemetryBatch,
} from "../src/contract.ts";
import { isPublic } from "../src/Access.ts";
import { FileStore } from "./host-files.ts";

interface HostEnv {
  readonly LOADER: WorkerLoader;
  readonly APPS: DurableObjectNamespace<AppHost>;
  readonly APP_CODE: string;
  readonly APP_NAME: string;
}

const ok = <A>(value: A): Result<A> => ({ ok: true, value });
const fail = (reason: string, message: string): Result<never> => ({
  ok: false,
  error: { reason, message },
});

const telemetry: Array<TelemetryBatch> = [];

class Accounts extends RpcTarget {
  async token(
    account: AccountRef,
    _use: { caller: string | null },
  ): Promise<Result<AccountCredential>> {
    if (account.owner.kind === "user" && account.owner.userId === "nobody") {
      return fail("NotLinked", `${account.name} is not linked`);
    }
    const who = account.owner.kind === "app" ? "app" : account.owner.userId;
    const token = `token-${account.name}-${who}`;
    return ok({
      method: "oauth",
      label: "Default",
      token,
      fields: { access_token: token },
      expiresAt: null,
      scopes: [],
    });
  }
  async owners(_name: string): Promise<Result<ReadonlyArray<AccountOwnerEntry>>> {
    return ok([
      { owner: { kind: "user", userId: "u1" }, label: "Default" },
      { owner: { kind: "user", userId: "u2" }, label: "Default" },
    ]);
  }
  async rejected(_account: AccountRef, _token: string): Promise<Result<{ renewed: boolean }>> {
    return ok({ renewed: true });
  }
}

class Settings extends RpcTarget {
  constructor(private readonly host: DurableObjectStub<AppHost>) {
    super();
  }
  async read(): Promise<Result<{ values: Record<string, string>; version: string; url: string }>> {
    return ok({
      values: { GREETING: "hello from settings", ...(await this.host.settingsRead()) },
      version: "1",
      url: "http://localhost/apps/notes",
    });
  }
}

/** Forwards to the app's host object, which keeps the files in its own storage. */
class Files extends RpcTarget {
  constructor(private readonly host: DurableObjectStub<AppHost>) {
    super();
  }
  read(path: string) {
    return this.host.fileRead(path);
  }
  stream(path: string, options?: { offset?: number; length?: number }) {
    return this.host.fileStream(path, options);
  }
  write(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    options?: { append?: boolean; exclusive?: boolean },
  ) {
    return this.host.fileWrite(path, data, options);
  }
  stat(path: string) {
    return this.host.fileStat(path);
  }
  list(path: string) {
    return this.host.fileList(path);
  }
  makeDirectory(path: string, options?: { recursive?: boolean }) {
    return this.host.fileMakeDirectory(path, options);
  }
  copy(from: string, to: string) {
    return this.host.fileCopy(from, to);
  }
  rename(from: string, to: string) {
    return this.host.fileRename(from, to);
  }
  remove(path: string, options?: { recursive?: boolean }) {
    return this.host.fileRemove(path, options);
  }
}

class Telemetry extends RpcTarget {
  async export(batch: TelemetryBatch): Promise<void> {
    telemetry.push(batch);
    if (telemetry.length > 200) telemetry.splice(0, telemetry.length - 200);
  }
}

/** The capability object, one per loaded app (`props.app`). */
export class Capabilities extends WorkerEntrypoint<HostEnv, { app: string }> {
  get accounts() {
    return new Accounts();
  }
  get settings() {
    return new Settings(this.env.APPS.get(this.env.APPS.idFromName(this.ctx.props.app)));
  }
  get files() {
    return new Files(this.env.APPS.get(this.env.APPS.idFromName(this.ctx.props.app)));
  }
  get telemetry() {
    return new Telemetry();
  }
  get clock() {
    const host = this.env.APPS.get(this.env.APPS.idFromName(this.ctx.props.app));
    return new (class Clock extends RpcTarget {
      async setWake(at: number | null) {
        await host.setWake(at);
      }
    })();
  }
}

/** A call into the app that does not settle in time fails, so the alarm handler is never held by one. */
const within = <A>(ms: number, what: string, promise: Promise<A>): Promise<A> =>
  new Promise<A>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause) => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });

/** The host's idle rule: let the app go when nothing is in flight and the next work is this far off. */
const IDLE_GAP_MS = 2_000;

export class AppHost extends DurableObject<HostEnv> {
  /** Calls into the app open now, a streaming response counting until its body ends. */
  #open = 0;

  #worker() {
    const name = this.ctx.storage.kv.get<string>("app-name") ?? this.env.APP_NAME;
    return this.env.LOADER.get(`app:${name}`, () => {
      const env: Omit<AppEnv, "EXECUTOR"> & { EXECUTOR: unknown } = {
        EXECUTOR: (this.ctx as unknown as { exports: Record<string, (o: unknown) => unknown> })
          .exports.Capabilities!({ props: { app: name } }),
        EXECUTOR_APP_ID: name,
        EXECUTOR_APP_URL: `https://${name}.apps.test`,
        EXECUTOR_CONTRACT_VERSION: CONTRACT_VERSION,
        EXECUTOR_APP_BUILD: `stub-build:${name}`,
      };
      return {
        compatibilityDate: "2026-07-30",
        compatibilityFlags: ["nodejs_compat"],
        mainModule: "app.js",
        modules: { "app.js": this.env.APP_CODE },
        env: env as Record<string, unknown>,
      };
    });
  }

  #public: Promise<ReadonlyArray<string>> | undefined;
  /** `describe().publicPaths`, read once from the bundle's entrypoint (a deploy would store it). */
  #publicPaths(): Promise<ReadonlyArray<string>> {
    this.#public ??= (this.#worker().getEntrypoint() as unknown as AppEntrypoint)
      .describe()
      .then((d) => d.publicPaths);
    return this.#public;
  }

  #app(): AppObject {
    return this.ctx.facets.get("app", () => {
      this.#log("start", null);
      return { class: this.#worker().getDurableObjectClass("App") };
    }) as unknown as AppObject;
  }

  #store: FileStore | undefined;
  get #files(): FileStore {
    this.#store ??= new FileStore(this.ctx.storage.sql);
    return this.#store;
  }
  async fileRead(path: string): Promise<Result<Uint8Array>> {
    return this.#files.read(path);
  }
  async fileStream(
    path: string,
    options?: { offset?: number; length?: number },
  ): Promise<Result<ReadableStream<Uint8Array>>> {
    return this.#files.stream(path, options);
  }
  fileWrite(
    path: string,
    data: Uint8Array | ReadableStream<Uint8Array>,
    options?: { append?: boolean; exclusive?: boolean },
  ): Promise<Result<null>> {
    return this.#files.write(path, data, options);
  }
  async fileStat(path: string): Promise<Result<FileInfo>> {
    return this.#files.stat(path);
  }
  async fileList(path: string): Promise<Result<ReadonlyArray<string>>> {
    return this.#files.list(path);
  }
  async fileMakeDirectory(path: string, options?: { recursive?: boolean }): Promise<Result<null>> {
    return this.#files.makeDirectory(path, options);
  }
  async fileCopy(from: string, to: string): Promise<Result<null>> {
    return this.#files.copy(from, to);
  }
  async fileRename(from: string, to: string): Promise<Result<null>> {
    return this.#files.rename(from, to);
  }
  async fileRemove(path: string, options?: { recursive?: boolean }): Promise<Result<null>> {
    return this.#files.remove(path, options);
  }
  /** The largest chunk one write received, so a test can tell a stream from a whole file. */
  async fileLargestChunk(): Promise<number> {
    return this.#files.largestChunk;
  }

  /** What the app said it started with, kept as a host stores it in place of the deploy's. */
  /** What a host keeps from a settle or wake answer: the description, and any events dropped. */
  #keepAnswer(settled: Settled) {
    if (settled.description !== undefined)
      this.ctx.storage.kv.put("description", settled.description);
    if (settled.eventsDropped !== undefined)
      this.ctx.storage.kv.put("events-dropped", [
        ...(this.ctx.storage.kv.get<Array<NonNullable<Settled["eventsDropped"]>>>(
          "events-dropped",
        ) ?? []),
        settled.eventsDropped,
      ]);
  }

  #log(event: string, detail: unknown) {
    this.ctx.storage.kv.put(`log:${String(Date.now()).padStart(15, "0")}:${crypto.randomUUID()}`, {
      event,
      detail,
      at: Date.now(),
    });
  }

  async #arm(at: number | null) {
    if (at === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(Date.now() + 5, at));
  }

  /** Run one call into the app; when it ends, ask for a decision. */
  async #call<A>(f: (app: AppObject) => Promise<A>): Promise<A> {
    this.#open += 1;
    try {
      return await f(this.#app());
    } finally {
      this.#open -= 1;
      this.#poke();
    }
  }

  /**
   * A call ended: decide soon, in the alarm handler. Nothing is awaited here. On
   * workerd, storage work started after a Durable Object's response has gone can
   * stall (the write lands, its promise never settles), and the alarm handler is
   * the one place that is alive for as long as it runs.
   */
  #poke() {
    this.ctx.storage.kv.put("recheck", Date.now());
    this.#rearm().catch((cause) => this.#log("rearm-failed", String(cause)));
  }

  /** When the alarm should fire: the app's next due work, or sooner to decide about the app. */
  #rearm() {
    const wake = this.ctx.storage.kv.get<number | null>("app-wake") ?? null;
    const recheck = this.ctx.storage.kv.get<number | null>("recheck") ?? null;
    const at = wake === null ? recheck : recheck === null ? wake : Math.min(wake, recheck);
    return this.#arm(at);
  }

  /** The app's settings a test has set (`POST /__host/settings`). */
  async settings(): Promise<Record<string, string>> {
    return this.ctx.storage.kv.get<Record<string, string>>("settings") ?? {};
  }

  /** The app reading its settings, counted (`settingsReads` in `/__host/state`). */
  async settingsRead(): Promise<Record<string, string>> {
    this.ctx.storage.kv.put(
      "settings-reads",
      (this.ctx.storage.kv.get<number>("settings-reads") ?? 0) + 1,
    );
    return this.settings();
  }

  /** The app's `clock.setWake`, through the capability object: the backstop. */
  async setWake(at: number | null) {
    const failing = this.ctx.storage.kv.get<number>("fail-set-wake") ?? 0;
    if (failing > 0) {
      this.ctx.storage.kv.put("fail-set-wake", failing - 1);
      this.#log("set-wake-failed", at);
      throw new Error("setWake refused by the test");
    }
    const from = Date.now();
    const slow = this.ctx.storage.kv.get<number>("slow-set-wake") ?? 0;
    if (slow > 0) await new Promise((done) => setTimeout(done, slow));
    this.#log("set-wake", at);
    this.ctx.storage.kv.put("app-wake", at);
    const spans = this.ctx.storage.kv.get<Array<{ from: number; to: number }>>("set-wakes") ?? [];
    this.ctx.storage.kv.put("set-wakes", [...spans, { from, to: Date.now() }]);
    await this.#rearm();
  }

  /**
   * The idle rule, in one place: in the alarm handler, wake the app if work is
   * due, ask its status, arm the alarm, and abort the facet when it is idle.
   */
  override async alarm() {
    this.#inAlarm += 1;
    try {
      await this.#alarm();
    } finally {
      this.#inAlarm -= 1;
    }
  }

  /** Alarm handlers running now: while one runs, workerd's getAlarm() reads null. */
  #inAlarm = 0;

  async #alarm() {
    const started = Date.now();
    this.ctx.storage.kv.put("recheck", null);
    this.#log("alarm", { at: started });
    try {
      const app = this.#app();
      let settled = await within(5_000, "settle()", app.settle());
      if (settled.batch !== null) telemetry.push(settled.batch);
      this.#keepAnswer(settled);
      if (settled.status.next !== null && settled.status.next <= Date.now() + 5) {
        settled = await within(15_000, "wake()", app.wake());
        if (settled.batch !== null) telemetry.push(settled.batch);
        this.#keepAnswer(settled);
        this.#log("woke", { ...settled.status, ms: Date.now() - started });
      }
      const status = settled.status;
      if (this.#open > 0) {
        this.ctx.storage.kv.put("app-wake", status.next);
        await this.#rearm();
        return;
      }
      this.ctx.storage.kv.put("app-wake", status.next);
      if (status.inFlight)
        this.ctx.storage.kv.put("recheck", status.askAgainAt ?? Date.now() + 250);
      await this.#rearm();
      const gap = status.next === null ? Infinity : status.next - Date.now();
      // external: a call can arrive while the host awaits, so nothing is awaited between this check and the abort.
      if (!status.inFlight && gap > IDLE_GAP_MS && this.#open === 0) {
        this.ctx.facets.abort("app", new Error("idle"));
        this.#log("abort", { next: status.next });
      }
    } catch (cause) {
      this.#log("alarm-failed", String(cause));
      this.ctx.storage.kv.put("recheck", Date.now() + 1_000);
      await this.#rearm();
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const named = request.headers.get("x-test-app");
    if (named !== null && this.ctx.storage.kv.get("app-name") === undefined)
      this.ctx.storage.kv.put("app-name", named);
    if (url.pathname.startsWith("/__host/")) {
      const method = url.pathname.slice("/__host/".length);
      const started = Date.now();
      if (method === "describe") {
        const entry = this.#worker().getEntrypoint() as unknown as AppEntrypoint;
        const value = await entry.describe();
        return Response.json({ value, ms: Date.now() - started });
      }
      if (
        method === "migrate" ||
        method === "wake" ||
        method === "status" ||
        method === "settle" ||
        method === "cleanup"
      ) {
        const value: unknown = await this.#call((app): Promise<unknown> => app[method]()).catch(
          (cause: unknown) => ({ failed: cause instanceof Error ? cause.message : String(cause) }),
        );
        if (typeof value === "object" && value !== null && "failed" in value)
          return Response.json({ error: value.failed }, { status: 500 });
        const batch = (value as { readonly batch?: TelemetryBatch | null } | null)?.batch;
        const answersSettled = method === "wake" || method === "settle" || method === "cleanup";
        if (answersSettled && batch !== undefined && batch !== null) telemetry.push(batch);
        if (answersSettled) this.#keepAnswer(value as Settled);
        return Response.json({ value, ms: Date.now() - started });
      }
      if (method === "query" && request.method === "POST") {
        const { sql } = (await request.json()) as { sql: string };
        const value: unknown = await this.#call(
          (app): Promise<unknown> =>
            app.query?.({ sql, maxRows: 1_000, maxBytes: 1_000_000, maxCellChars: 200 }) ??
            Promise.resolve({ ok: false, error: { reason: "Unsupported", message: "no query" } }),
        );
        return Response.json({ value, ms: Date.now() - started });
      }
      if (method === "events-taken" && request.method === "POST") {
        const through = Number(url.searchParams.get("through"));
        await this.#call(
          (app): Promise<unknown> => app.eventsTaken?.(through) ?? Promise.resolve(),
        );
        return Response.json({ ok: true });
      }
      if (method === "account-event" && request.method === "POST") {
        const event = (await request.json()) as AccountEvent;
        const value: unknown = await this.#call((app): Promise<unknown> => app.accountEvent(event));
        return Response.json({ value, ms: Date.now() - started });
      }
      if (method === "settings" && request.method === "POST") {
        const values = (await request.json()) as Record<string, string>;
        this.ctx.storage.kv.put("settings", { ...(await this.settings()), ...values });
        return Response.json({ ok: true });
      }
      if (method === "slow-set-wake") {
        this.ctx.storage.kv.put("slow-set-wake", Number(url.searchParams.get("ms") ?? "0"));
        return Response.json({ ok: true });
      }
      if (method === "fail-set-wake") {
        this.ctx.storage.kv.put("fail-set-wake", Number(url.searchParams.get("times") ?? "1"));
        return Response.json({ ok: true });
      }
      if (method === "evict") {
        this.ctx.facets.abort("app", new Error("evicted by the test"));
        return Response.json({ evicted: true });
      }
      if (method === "state") {
        return Response.json({
          alarm: await this.ctx.storage.getAlarm(),
          description: this.ctx.storage.kv.get("description") ?? null,
          inAlarm: this.#inAlarm > 0,
          settingsReads: this.ctx.storage.kv.get<number>("settings-reads") ?? 0,
          setWakes: this.ctx.storage.kv.get<Array<{ from: number; to: number }>>("set-wakes") ?? [],
          eventsDropped: this.ctx.storage.kv.get("events-dropped") ?? [],
          open: this.#open,
          wake: this.ctx.storage.kv.get<number | null>("app-wake") ?? null,
          recheck: this.ctx.storage.kv.get<number | null>("recheck") ?? null,
          log: [...this.ctx.storage.kv.list({ prefix: "log:" })].map(([, value]) => value),
          telemetry: {
            batches: telemetry.length,
            dropped: telemetry.reduce((sum, b) => sum + (b.dropped ?? 0), 0),
            runs: telemetry.flatMap((b) => b.runs ?? []),
            spans: telemetry.flatMap((b) => b.spans.map((s) => s.name)),
            failedSpans: telemetry.flatMap((b) =>
              b.spans
                .filter((s) => s.status === "error")
                .map((s) => ({
                  name: s.name,
                  type: s.attributes["error.type"] ?? null,
                  message: s.attributes["exception.message"] ?? null,
                })),
            ),
            logs: telemetry.flatMap((b) =>
              b.logs.map((l) => ({ time: l.time, message: l.message.map(String).join(" ") })),
            ),
          },
        });
      }
      return new Response("unknown host method", { status: 404 });
    }
    if (
      request.headers.get("x-test-outsider") !== null &&
      !isPublic(await this.#publicPaths(), url.pathname)
    ) {
      return new Response("Sign in to reach this app", { status: 401 });
    }
    const headers = new Headers(request.headers);
    headers.delete(IDENTITY_HEADER);
    headers.delete(CALL_HEADER);
    const outsider = request.headers.get("x-test-outsider") !== null;
    const within = headers.get("x-test-first-response-ms");
    headers.delete("x-test-first-response-ms");
    if (outsider || within !== null)
      headers.set(
        CALL_HEADER,
        JSON.stringify({
          invocation: crypto.randomUUID(),
          via: outsider ? "public" : "request",
          reference: null,
          ...(within === null ? {} : { firstResponseBy: Date.now() + Number(within) }),
        }),
      );
    const user = headers.get("x-test-user");
    headers.delete("x-test-user");
    if (user !== null) {
      const identity: CallerIdentity = {
        user: { id: user, name: `User ${user}` },
        organization: { id: "local" },
      };
      headers.set(IDENTITY_HEADER, JSON.stringify(identity));
    }
    this.#open += 1;
    let response: Response;
    try {
      response = await this.#app().fetch(new Request(request, { headers }));
    } catch (cause) {
      this.#open -= 1;
      this.#poke();
      throw cause;
    }
    if (response.body === null) {
      this.#open -= 1;
      this.#poke();
      return response;
    }
    // external: a reader that stops at a known length never pulls the end; reading ahead (high-water mark 1) still sees it.
    const reader = response.body.getReader();
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      this.#open -= 1;
      this.#poke();
    };
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            await finish();
            controller.close();
          } else controller.enqueue(chunk.value);
        } catch (cause) {
          await finish();
          controller.error(cause);
        }
      },
      cancel: async (reason) => {
        await finish();
        await reader.cancel(reason);
      },
    });
    // external: workerd sends a body from a JavaScript stream chunked, dropping its content-length, unless the length is fixed.
    const length = response.headers.get("content-length");
    return new Response(
      length === null ? body : body.pipeThrough(new FixedLengthStream(Number(length))),
      response,
    );
  }
}

export default {
  fetch(request: Request, env: HostEnv) {
    const app = request.headers.get("x-test-app") ?? env.APP_NAME;
    return env.APPS.get(env.APPS.idFromName(app)).fetch(request);
  },
};
