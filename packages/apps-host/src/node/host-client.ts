import { Context, Effect, FileSystem, Option, Path, Schema } from "effect";
import { BODY_FRAMES_HEADER, BODY_LENGTH_HEADER, unframe } from "../contracts/body-frames.ts";
import type { FileLimits, HostLimits } from "../contracts/limits.ts";
import type { AddressAnswer } from "../contracts/private-address.ts";
import { makeFileStore } from "./files.ts";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  APP_AUTHORIZATION_HEADER,
  PINS_HEADER,
  type CallPins,
  buildOwnerHeader,
  leanBuildHeader,
  HostPaths,
  PLATFORM_STOP_HEADER,
  HOST_FAILURE_HEADER,
  AppHostFailed,
  AppHostUnanswered,
  PlatformStopped,
  platformStopOfTag,
  platformStops,
  type HostRestart,
  type RecordsRequest,
  type BuildOutcome,
  type PreparedBuild,
  type AppRemoval,
  type RunningBuild,
  type StoredBuild,
} from "../contracts/host-api.ts";
import {
  CALL_HEADER,
  IDENTITY_HEADER,
  type AccountCredential,
  type AccountProfile,
  type AppDescription,
  type AccountRef,
  type CheckResult,
  type CallContext,
  type CallerIdentity,
  type Result,
} from "../../../apps-next/src/contract.ts";
import type { GivenBack } from "../contracts/capability-paths.ts";
import { AppsHostUnavailable } from "../contracts/errors.ts";
import { buildOutOfMemory } from "@executor-js/sdk/core";

export interface AppsHost {
  readonly build: (
    files: Readonly<Record<string, string>>,
    owner: string,
  ) => Effect.Effect<BuildOutcome, AppsHostUnavailable>;
  readonly storeBuild: (
    build: string,
    stored: StoredBuild,
  ) => Effect.Effect<void, AppsHostUnavailable>;
  readonly storePreview: (
    build: string,
    preview: StoredPreview,
  ) => Effect.Effect<void, AppsHostUnavailable>;
  readonly preview: (
    build: string,
  ) => Effect.Effect<Option.Option<StoredPreview>, AppsHostUnavailable>;
  readonly describe: (
    app: string,
    build: string,
  ) => Effect.Effect<Result<AppDescription>, AppsHostUnavailable>;
  readonly deploy: (
    app: string,
    build: string,
    owner: string,
  ) => Effect.Effect<Result<PreparedBuild>, AppsHostUnavailable>;
  readonly remove: (app: string) => Effect.Effect<boolean | undefined, AppsHostUnavailable>;
  readonly giveBack: (app: string) => Effect.Effect<Result<GivenBack>, AppsHostUnavailable>;
  readonly touch: (app: string) => Effect.Effect<void, AppsHostUnavailable>;
  readonly icon: (
    src: string,
  ) => Effect.Effect<
    | { readonly ok: true; readonly mimeType: string; readonly base64: string }
    | { readonly ok: false; readonly reason: string },
    AppsHostUnavailable
  >;
  readonly refusedAddresses: (
    addresses: ReadonlyArray<string>,
  ) => Effect.Effect<AddressAnswer, AppsHostUnavailable>;
  readonly start: (
    active: ReadonlyArray<string>,
    restart?: HostRestart,
  ) => Effect.Effect<{ readonly due: number; readonly later: number }, AppsHostUnavailable>;
  readonly events: (app: string) => Effect.Effect<void, AppsHostUnavailable>;
  readonly restart: (app: string) => Effect.Effect<void, AppsHostUnavailable>;
  readonly restartHost?: Effect.Effect<void>;
  readonly checkSetting: (
    app: string,
    setting: string,
  ) => Effect.Effect<Result<CheckResult>, AppsHostUnavailable>;
  readonly readProfile: (
    app: string,
    account: AccountRef,
  ) => Effect.Effect<Result<AccountProfile>, AppsHostUnavailable>;
  readonly checkCredential: (
    app: string,
    account: AccountRef,
    credential: AccountCredential,
  ) => Effect.Effect<Result<AccountProfile>, AppsHostUnavailable>;
  readonly pruneVendor: (
    builds: ReadonlyArray<string>,
    graceMs?: number,
  ) => Effect.Effect<{ readonly kept: number; readonly removed: number }, AppsHostUnavailable>;
  readonly pruneBuilds: (
    builds: ReadonlyArray<string>,
    graceMs: number,
  ) => Effect.Effect<
    { readonly kept: number; readonly removed: number; readonly removedBytes: number },
    AppsHostUnavailable
  >;
  readonly running: (app: string) => Effect.Effect<RunningBuild | null, AppsHostUnavailable>;
  readonly records: (
    app: string,
    request: RecordsRequest,
  ) => Effect.Effect<Result<unknown>, AppsHostUnavailable>;
  readonly call: (
    app: string,
    request: Request,
    caller: CallerIdentity | undefined,
    source?: CallSource,
  ) => Effect.Effect<Response, AppsHostUnavailable>;
  readonly fetchFor: (
    app: string,
    caller: CallerIdentity | undefined,
    source?: CallSource,
  ) => typeof globalThis.fetch;
  readonly changes: (app: string, signal: AbortSignal) => Response;
  readonly deployed: (app: string, build: string) => Effect.Effect<void, AppsHostUnavailable>;
  readonly commandHint?: (
    app: string,
    since: number,
    said: string,
  ) => Effect.Effect<string | undefined>;
}

export interface CallSource {
  readonly via: string;
  readonly reference?: string | null | undefined;
  readonly from?: "gateway" | "address" | undefined;
  readonly approval?: string | null | undefined;
  readonly invocation?: string | undefined;
  readonly build?: string | undefined;
  readonly revision?: string | undefined;
  readonly pins?: CallPins | undefined;
  readonly callerSession?: string | undefined;
}

export const describeCall = (
  request: Request,
  source: CallSource,
): Pick<CallContext, "kind" | "name"> => {
  const address = {
    kind: "request" as const,
    name: `${request.method} ${new URL(request.url).pathname}`,
  };
  if (source.from !== "gateway") return address;
  if (source.via === "internal")
    return {
      kind: source.pins === undefined ? "internal" : "tool",
      name: request.headers.get("mcp-method") ?? address.name,
    };
  const method = request.headers.get("mcp-method");
  if (method === "tools/call")
    return { kind: "tool", name: request.headers.get("mcp-name") ?? method };
  return method === null ? address : { kind: "mcp", name: method };
};

export const AppsHost = Context.Service<AppsHost>("@executor-js/apps-host/AppsHost");

export type CapabilitiesHandler = Effect.Effect<
  HttpServerResponse.HttpServerResponse | undefined,
  unknown,
  HttpServerRequest.HttpServerRequest
>;

export interface HostStart {
  readonly capabilities: CapabilitiesHandler;
  readonly hostLimits?: HostLimits | undefined;
  readonly onRestart?: ((restart: HostRestart, output: string) => void) | undefined;
}

export interface AppEgress {
  readonly allowPrivateAppFetch?: boolean | undefined;
  readonly privateOrigins?: ReadonlyArray<string> | undefined;
}

export interface StoredObject {
  readonly name: string;
  readonly writtenAt: number;
  readonly size?: number | undefined;
}

export interface BuildStore {
  readonly put: (build: string, content: string) => Effect.Effect<void, unknown>;
  readonly get: (build: string) => Effect.Effect<Option.Option<string>, unknown>;
  readonly list: Effect.Effect<ReadonlyArray<StoredObject>, unknown>;
  readonly remove: (name: string) => Effect.Effect<void, unknown>;
  readonly nameOf: (build: string) => string;
}

export interface VendorStore {
  readonly put: (key: string, content: string) => Effect.Effect<void, unknown>;
  readonly get: (key: string) => Effect.Effect<Option.Option<string>, unknown>;
  readonly has: (key: string) => Effect.Effect<boolean, unknown>;
  readonly list: Effect.Effect<ReadonlyArray<StoredObject>, unknown>;
  readonly remove: (name: string) => Effect.Effect<void, unknown>;
  readonly nameOf: (key: string) => string;
}

export interface FileStore {
  readonly handle: (
    app: string,
    operation: string,
    url: URL,
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, unknown>;
  readonly removeApp: (app: string) => Effect.Effect<boolean, unknown>;
}

export interface HostStores {
  readonly builds: BuildStore;
  readonly vendor: VendorStore;
  readonly files: FileStore;
}

export interface HostSocket {
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: () => void): void;
  close(): void;
}

export interface HostTransport {
  readonly origin: string;
  readonly secret: string;
  readonly send: (request: Request) => Promise<Response>;
  readonly socket: (url: URL, headers: Readonly<Record<string, string>>) => HostSocket;
  readonly stoppedForMemory?: ((cause: unknown, lean: boolean) => boolean) | undefined;
}

interface Unanswered {
  readonly error: AppsHostUnavailable;
  readonly cause?: unknown;
}

const VENDOR_GRACE_MS = 10 * 60_000;
const CHANGES_HEARTBEAT_MS = 25_000;
const TRACE_HEADERS = ["traceparent", "tracestate", "b3"] as const;
const StoredBuildJson = Schema.fromJsonString(Schema.Unknown);

export const StoredPreview = Schema.Struct({
  files: Schema.Array(Schema.Struct({ path: Schema.String, base64: Schema.String })),
  buildMs: Schema.Number,
});
export type StoredPreview = typeof StoredPreview.Type;

const StoredPreviewJson = Schema.fromJsonString(StoredPreview);

export const previewBuildName = (build: string) => `${build}.preview`;

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const randomHex = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

export const controlHandler = (
  stores: HostStores,
  capabilities?: CapabilitiesHandler,
  pageChunk?: (file: string) => Effect.Effect<Uint8Array, unknown>,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://control.internal");
    const chunk = /^\/page-vendor\/((?:node_modules|surface)\/[A-Za-z0-9@._/-]+)$/u.exec(
      url.pathname,
    )?.[1];
    if (chunk !== undefined && !chunk.split("/").includes("..") && request.method === "GET")
      return pageChunk === undefined
        ? HttpServerResponse.empty({ status: 404 })
        : yield* pageChunk(chunk).pipe(
            Effect.map((bytes) =>
              HttpServerResponse.uint8Array(bytes, { contentType: "text/javascript" }),
            ),
            Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 404 }))),
          );
    const fileRoute = /^\/files\/([^/]+)\/([a-z]+)$/u.exec(url.pathname);
    if (fileRoute?.[1] !== undefined && fileRoute[2] !== undefined)
      return yield* stores.files.handle(
        decodeURIComponent(fileRoute[1]),
        fileRoute[2],
        url,
        request,
      );
    const build = /^\/builds\/([^/]+)$/u.exec(url.pathname)?.[1];
    const vendor = /^\/vendor\/([0-9a-f]{64})$/u.exec(url.pathname)?.[1];
    if (build === undefined && vendor === undefined)
      return (
        (capabilities === undefined ? undefined : yield* capabilities) ??
        HttpServerResponse.empty({ status: 404 })
      );
    if (request.method === "PUT" && vendor !== undefined) {
      yield* stores.vendor.put(vendor, yield* request.text);
      yield* Effect.logInfo("A vendor set was built during a deploy", { key: vendor });
      return HttpServerResponse.empty({ status: 204 });
    }
    if (request.method === "HEAD" && vendor !== undefined)
      return HttpServerResponse.empty({ status: (yield* stores.vendor.has(vendor)) ? 200 : 404 });
    const content =
      build !== undefined
        ? yield* stores.builds.get(decodeURIComponent(build))
        : yield* stores.vendor.get(vendor!);
    if (request.method === "HEAD")
      return HttpServerResponse.empty({ status: Option.isSome(content) ? 200 : 404 });
    return Option.isNone(content)
      ? HttpServerResponse.empty({ status: 404 })
      : HttpServerResponse.text(content.value, { contentType: "application/json" });
  }).pipe(Effect.orDie);

const parseCallInvocation = (header: string | null): string | undefined => {
  if (header === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(header);
    return typeof parsed === "object" &&
      parsed !== null &&
      "invocation" in parsed &&
      typeof parsed.invocation === "string"
      ? parsed.invocation
      : undefined;
  } catch {
    return undefined;
  }
};

export const makeAppsHost = (transport: HostTransport, stores: HostStores): AppsHost => {
  const headers = { authorization: `Bearer ${transport.secret}` };
  const unavailable = (cause: unknown) =>
    new AppsHostUnavailable({
      message:
        cause instanceof Error && cause.cause !== undefined
          ? `${String(cause)} (${String(cause.cause)})`
          : String(cause),
    });
  const request = <A>(
    pathname: string,
    body: unknown,
    extra: Readonly<Record<string, string>> = {},
  ): Effect.Effect<A, Unanswered> =>
    Effect.gen(function* () {
      const started = Date.now();
      const waited = () => `${Date.now() - started} ms`;
      const response = yield* Effect.tryPromise({
        try: () =>
          transport.send(
            new Request(new URL(pathname, transport.origin), {
              method: "POST",
              redirect: "manual",
              headers: { ...headers, ...extra, "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
          ),
        catch: (cause) => ({
          cause,
          error: new AppsHostUnavailable({
            message: `The app host did not answer ${pathname} (waited ${waited()}): ${String(cause)}`,
          }),
        }),
      });
      if (!response.ok) {
        const text = yield* Effect.promise(() => response.text().catch(() => ""));
        return yield* Effect.fail({
          error: new AppsHostUnavailable({
            message: `The app host answered ${response.status} to ${pathname} after ${waited()}${text === "" ? "" : `: ${text.slice(0, 1_000)}`}`,
          }),
        });
      }
      return yield* Effect.tryPromise({
        try: () => response.json() as Promise<A>,
        catch: (cause) => ({
          cause,
          error: new AppsHostUnavailable({
            message: `The app host's answer to ${pathname} after ${waited()} was not JSON: ${String(cause)}`,
          }),
        }),
      });
    });
  const logged = (pathname: string, error: AppsHostUnavailable) =>
    Effect.logError("The app host failed a request", { path: pathname, reason: error.message });
  const reported =
    (pathname: string) =>
    ({ error }: Unanswered) =>
      Effect.andThen(logged(pathname, error), Effect.fail(error));
  const post = <A>(pathname: string, body: unknown) =>
    request<A>(pathname, body).pipe(Effect.catch(reported(pathname)));
  const build: AppsHost["build"] = (files, owner) => {
    const compile = (lean: boolean) =>
      request<BuildOutcome>(HostPaths.compile, files, {
        [buildOwnerHeader]: owner,
        ...(lean ? { [leanBuildHeader]: "true" } : {}),
      });
    const outOfMemory = (lean: boolean) => (unanswered: Unanswered) =>
      transport.stoppedForMemory?.(unanswered.cause, lean) === true;
    return compile(false).pipe(
      Effect.catchIf(outOfMemory(false), ({ error }) =>
        Effect.logWarning("A build ran out of memory and is tried once more, without a preview", {
          reason: error.message,
        }).pipe(
          Effect.andThen(Effect.annotateCurrentSpan("build.memory_retry", true)),
          Effect.andThen(compile(true)),
          Effect.catchIf(outOfMemory(true), (again) =>
            Effect.as(logged(HostPaths.compile, again.error), {
              ok: false,
              error: { reason: "BuildFailed", message: buildOutOfMemory, outOfMemory: true },
            } satisfies BuildOutcome),
          ),
        ),
      ),
      Effect.catch(reported(HostPaths.compile)),
    );
  };
  const stoppedByThePlatform = async (response: Response): Promise<Response> => {
    if (response.headers.get(HOST_FAILURE_HEADER) !== null) {
      const failed = (await response.json().catch(() => ({}))) as { readonly message?: unknown };
      throw new AppHostFailed(
        typeof failed.message === "string" ? failed.message : "The app host failed the call.",
      );
    }
    const tag = response.headers.get(PLATFORM_STOP_HEADER);
    if (tag === null) return response;
    const answer = (await response.json().catch(() => ({}))) as { readonly message?: unknown };
    const stop = platformStopOfTag(tag, typeof answer.message === "string" ? answer.message : tag);
    if (stop === undefined) return response;
    throw new PlatformStopped(stop);
  };
  const unframed = (response: Response): Response => {
    if (response.headers.get(BODY_FRAMES_HEADER) === null || response.body === null)
      return response;
    const headers = new Headers(response.headers);
    headers.delete(BODY_FRAMES_HEADER);
    const length = headers.get(BODY_LENGTH_HEADER);
    headers.delete(BODY_LENGTH_HEADER);
    headers.delete("transfer-encoding");
    if (length !== null) headers.set("content-length", length);
    return new Response(unframe(response.body), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
  const intoApp = (
    app: string,
    request: Request,
    caller: CallerIdentity | undefined,
    source: CallSource = { via: caller === undefined ? "public" : "request" },
  ) => {
    const url = new URL(request.url);
    const forwarded = new Headers(request.headers);
    forwarded.delete(IDENTITY_HEADER);
    if (caller !== undefined) forwarded.set(IDENTITY_HEADER, JSON.stringify(caller));
    forwarded.delete(CALL_HEADER);
    forwarded.delete(PINS_HEADER);
    if (source.from === "gateway" && source.pins !== undefined && source.pins.accounts.length > 0)
      forwarded.set(PINS_HEADER, JSON.stringify(source.pins));
    for (const name of TRACE_HEADERS) forwarded.delete(name);
    const described = describeCall(request, source);
    const call: CallContext = {
      invocation: source.invocation ?? crypto.randomUUID(),
      via: source.via,
      reference: source.reference ?? null,
      ...described,
      ...(described.kind === "tool" && source.approval !== undefined && source.approval !== null
        ? { approval: source.approval }
        : {}),
      ...(source.build === undefined ? {} : { build: source.build }),
      ...(described.kind === "tool" && source.revision !== undefined
        ? { revision: source.revision }
        : {}),
      ...((described.kind === "tool" || described.kind === "mcp") &&
      source.callerSession !== undefined
        ? { callerSession: source.callerSession }
        : {}),
      ...(described.name === "tools/list" ? { readsUnavailableParts: true } : {}),
    };
    forwarded.set(CALL_HEADER, JSON.stringify(call));
    forwarded.set(BODY_FRAMES_HEADER, "1");
    forwarded.set("traceparent", `00-${randomHex(16)}-${randomHex(8)}-01`);
    const appAuthorization = request.headers.get("authorization");
    forwarded.delete(APP_AUTHORIZATION_HEADER);
    if (appAuthorization !== null) forwarded.set(APP_AUTHORIZATION_HEADER, appAuthorization);
    forwarded.set("authorization", headers.authorization);
    return new Request(new URL(HostPaths.app(app, url.pathname) + url.search, transport.origin), {
      method: request.method,
      headers: forwarded,
      redirect: "manual",
      signal: request.signal,
      ...(request.body === null ? {} : { body: request.body, duplex: "half" }),
    } as RequestInit);
  };
  const sendIntoApp = (app: string, request: Request): Promise<Response> => {
    const invocation = parseCallInvocation(request.headers.get(CALL_HEADER));
    if (invocation === undefined) return transport.send(request);
    const call = { open: true };
    const stop = () => {
      if (!call.open) return;
      call.open = false;
      void transport
        .send(
          new Request(new URL(HostPaths.stop(app), transport.origin), {
            method: "POST",
            redirect: "manual",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ invocation }),
          }),
        )
        .then((response) => response.body?.cancel())
        .catch(() => undefined);
    };
    request.signal.addEventListener("abort", stop, { once: true });
    const ended = () => {
      call.open = false;
      request.signal.removeEventListener("abort", stop);
    };
    return transport.send(request).then(
      (response) => {
        if (response.body === null) {
          ended();
          return response;
        }
        const reader = response.body.getReader();
        return new Response(
          new ReadableStream<Uint8Array>({
            pull: (controller) =>
              reader.read().then((chunk) => {
                if (!chunk.done) return controller.enqueue(chunk.value);
                ended();
                controller.close();
              }),
            cancel: (reason) => reader.cancel(reason),
          }),
          { status: response.status, statusText: response.statusText, headers: response.headers },
        );
      },
      (error: unknown) => {
        if (!request.signal.aborted) ended();
        throw error;
      },
    );
  };
  return {
    build,
    storeBuild: (build, stored) =>
      Schema.encodeEffect(StoredBuildJson)(stored).pipe(
        Effect.flatMap((content) => stores.builds.put(build, content)),
        Effect.mapError(unavailable),
      ),
    storePreview: (build, preview) =>
      Schema.encodeEffect(StoredPreviewJson)(preview).pipe(
        Effect.flatMap((content) => stores.builds.put(previewBuildName(build), content)),
        Effect.mapError(unavailable),
      ),
    preview: (build) =>
      stores.builds.get(previewBuildName(build)).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: (content) =>
              Effect.map(Schema.decodeUnknownEffect(StoredPreviewJson)(content), Option.some),
          }),
        ),
        Effect.mapError(unavailable),
      ),
    describe: (app, build) => post<Result<AppDescription>>(HostPaths.describe(app), { build }),
    deploy: (app, build, owner) =>
      post<Result<PreparedBuild>>(HostPaths.deploy(app), { build, owner }),
    remove: (app) =>
      post<Result<AppRemoval | null>>(HostPaths.remove(app), {}).pipe(
        Effect.flatMap((answer) =>
          answer.ok
            ? Effect.succeed(answer.value?.removed)
            : Effect.fail(new AppsHostUnavailable({ message: answer.error.message })),
        ),
      ),
    giveBack: (app) => post<Result<GivenBack>>(HostPaths.giveBack(app), {}),
    touch: (app) => post<unknown>(HostPaths.touch(app), {}).pipe(Effect.asVoid),
    icon: (src) =>
      post<
        | { readonly ok: true; readonly mimeType: string; readonly base64: string }
        | { readonly ok: false; readonly reason: string }
      >(HostPaths.icon, { src }),
    refusedAddresses: (addresses) => post<AddressAnswer>(HostPaths.addresses, { addresses }),
    events: (app) => post<unknown>(HostPaths.events(app), {}).pipe(Effect.asVoid),
    restart: (app) =>
      post<Result<null>>(HostPaths.restart(app), {}).pipe(
        Effect.flatMap((restarted) =>
          restarted.ok
            ? Effect.void
            : Effect.fail(new AppsHostUnavailable({ message: restarted.error.message })),
        ),
      ),
    checkSetting: (app, setting) => post<Result<CheckResult>>(HostPaths.check(app), { setting }),
    readProfile: (app, account) =>
      post<Result<AccountProfile>>(HostPaths.profile(app), { account }),
    checkCredential: (app, account, credential) =>
      post<Result<AccountProfile>>(HostPaths.checkCredential(app), { account, credential }),
    start: (active, restart) =>
      post<Result<{ readonly due: number; readonly later: number }>>(HostPaths.start, {
        active,
        ...(restart === undefined ? {} : { restart }),
      }).pipe(
        Effect.flatMap((result) =>
          result.ok ? Effect.succeed(result.value) : Effect.fail(unavailable(result.error)),
        ),
      ),
    pruneVendor: (builds, graceMs = VENDOR_GRACE_MS) =>
      Effect.gen(function* () {
        const keep = new Set<string>();
        for (const build of builds) {
          const content = yield* stores.builds.get(build);
          if (Option.isNone(content)) continue;
          const vendor = recordOf(JSON.parse(content.value))?.vendor;
          if (typeof vendor === "string") keep.add(stores.vendor.nameOf(vendor));
        }
        const now = Date.now();
        let removed = 0;
        for (const stored of yield* stores.vendor.list) {
          if (keep.has(stored.name)) continue;
          if (now - stored.writtenAt < graceMs) continue;
          yield* stores.vendor.remove(stored.name);
          removed += 1;
        }
        return { kept: keep.size, removed };
      }).pipe(Effect.mapError(unavailable)),
    pruneBuilds: (builds, graceMs) =>
      Effect.gen(function* () {
        const keep = new Set(
          builds.flatMap((build) => [
            stores.builds.nameOf(build),
            stores.builds.nameOf(previewBuildName(build)),
          ]),
        );
        const now = Date.now();
        let removed = 0;
        let removedBytes = 0;
        for (const stored of yield* stores.builds.list) {
          if (keep.has(stored.name)) continue;
          if (now - stored.writtenAt < graceMs) continue;
          yield* stores.builds.remove(stored.name);
          removed += 1;
          removedBytes += stored.size ?? 0;
        }
        return { kept: keep.size, removed, removedBytes };
      }).pipe(Effect.mapError(unavailable)),
    running: (app) => post<RunningBuild | null>(HostPaths.running(app), {}),
    records: (app, request) => post<Result<unknown>>(HostPaths.records(app), request),
    call: (app, request, caller, source) =>
      Effect.tryPromise({
        try: () => sendIntoApp(app, intoApp(app, request, caller, source)).then(unframed),
        catch: unavailable,
      }),
    fetchFor: (app, caller, source) => (input, init) =>
      sendIntoApp(app, intoApp(app, new Request(input, init), caller, source))
        .then(unframed, (error: unknown) => {
          const text = `${String(error)} ${String((error as { readonly cause?: unknown } | null)?.cause ?? "")}`;
          throw /ECONNRESET|socket connection was closed|socket hang up|other side closed|UND_ERR_SOCKET|terminated/iu.test(
            text,
          )
            ? new PlatformStopped({
                ...platformStops.restarted(),
                message: `${platformStops.restarted().message} ${text.trim()}`,
              })
            : new AppHostUnanswered(`The app host did not answer this call: ${text.trim()}`);
        })
        .then(stoppedByThePlatform),
    changes: (app, signal) => {
      const encoder = new TextEncoder();
      let socket: HostSocket | undefined;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      const stop = () => {
        if (heartbeat !== undefined) clearInterval(heartbeat);
        socket?.close();
      };
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          const url = new URL(HostPaths.changes(app), transport.origin);
          url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
          socket = transport.socket(url, headers);
          const send = (text: string) => {
            try {
              controller.enqueue(encoder.encode(text));
            } catch {
              stop();
            }
          };
          send(": open\n\n");
          socket.addEventListener("message", (message) => {
            const event = message.data === "deployed" ? "deployed" : "change";
            send(`event: ${event}\ndata: {}\n\n`);
          });
          socket.addEventListener("close", () => {
            if (heartbeat !== undefined) clearInterval(heartbeat);
            try {
              controller.close();
            } catch {}
          });
          heartbeat = setInterval(() => send(": heartbeat\n\n"), CHANGES_HEARTBEAT_MS);
          signal.addEventListener("abort", stop, { once: true });
        },
        cancel: stop,
      });
      return new Response(body, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
        },
      });
    },
    deployed: (app, build) => post<unknown>(HostPaths.deployed(app), { build }).pipe(Effect.asVoid),
  };
};

export const workerSocket =
  (send: (request: Request) => Promise<Response>) =>
  (url: URL, headers: Readonly<Record<string, string>>): HostSocket => {
    const listeners: {
      message: Array<(event: { readonly data: unknown }) => void>;
      close: Array<() => void>;
    } = { message: [], close: [] };
    let open: { close(): void } | undefined;
    let closed = false;
    const http = new URL(url);
    http.protocol = http.protocol === "wss:" ? "https:" : "http:";
    void send(
      new Request(http, { headers: { ...headers, upgrade: "websocket" }, redirect: "manual" }),
    ).then(
      (response) => {
        const socket = (
          response as Response & {
            webSocket?: {
              accept(): void;
              close(): void;
              addEventListener(type: string, listener: (event: { data: unknown }) => void): void;
            } | null;
          }
        ).webSocket;
        if (socket === undefined || socket === null) {
          for (const listener of listeners.close) listener();
          return;
        }
        socket.accept();
        open = socket;
        if (closed) socket.close();
        socket.addEventListener("message", (event) => {
          for (const listener of listeners.message) listener(event);
        });
        socket.addEventListener("close", () => {
          for (const listener of listeners.close) listener();
        });
      },
      () => {
        for (const listener of listeners.close) listener();
      },
    );
    return {
      addEventListener: (type: "message" | "close", listener: never) => {
        (listeners[type] as Array<unknown>).push(listener);
      },
      close: () => {
        closed = true;
        open?.close();
      },
    } as HostSocket;
  };

export const copyShippedVendorSetsIntoTheInstanceStore = (stores: HostStores, directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* fs.exists(directory))) return;
    for (const name of yield* fs.readDirectory(directory)) {
      const key = /^([0-9a-f]{64})\.json$/u.exec(name)?.[1];
      if (key === undefined || (yield* stores.vendor.has(key))) continue;
      yield* stores.vendor.put(key, yield* fs.readFileString(path.join(directory, name)));
      yield* Effect.logInfo("A shipped vendor set was added to this instance's store", { key });
    }
  });

export const fileSystemStores = (directory: string, fileLimits: FileLimits) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const builds = path.join(directory, "builds");
    yield* fs.makeDirectory(builds, { recursive: true, mode: 0o700 });
    const buildFile = (build: string) => path.join(builds, `${encodeURIComponent(build)}.json`);
    const vendorDirectory = path.join(directory, "vendor");
    yield* fs.makeDirectory(vendorDirectory, { recursive: true, mode: 0o700 });
    const vendorName = (key: string) => `${encodeURIComponent(key)}.json`;
    const vendorFile = (key: string) => path.join(vendorDirectory, vendorName(key));
    const read = (file: string) => fs.readFileString(file).pipe(Effect.option);
    const stores: HostStores = {
      builds: {
        put: (build, content) => fs.writeFileString(buildFile(build), content),
        get: (build) => read(buildFile(build)),
        list: Effect.gen(function* () {
          const now = Date.now();
          return yield* Effect.forEach(yield* fs.readDirectory(builds), (name) =>
            Effect.map(fs.stat(path.join(builds, name)), (info) => ({
              name,
              writtenAt: Option.getOrUndefined(info.mtime)?.getTime() ?? now,
              size: Number(info.size),
            })),
          );
        }),
        remove: (name) => fs.remove(path.join(builds, name)),
        nameOf: (build) => `${encodeURIComponent(build)}.json`,
      },
      vendor: {
        put: (key, content) =>
          fs
            .writeFileString(`${vendorFile(key)}.partial`, content)
            .pipe(Effect.andThen(fs.rename(`${vendorFile(key)}.partial`, vendorFile(key)))),
        get: (key) => read(vendorFile(key)),
        has: (key) => fs.exists(vendorFile(key)),
        list: Effect.gen(function* () {
          const now = Date.now();
          return yield* Effect.forEach(yield* fs.readDirectory(vendorDirectory), (name) =>
            Effect.map(fs.stat(path.join(vendorDirectory, name)), (info) => ({
              name,
              writtenAt: Option.getOrUndefined(info.mtime)?.getTime() ?? now,
            })),
          );
        }),
        remove: (name) => fs.remove(path.join(vendorDirectory, name)),
        nameOf: vendorName,
      },
      files: yield* makeFileStore({ directory, limits: fileLimits }),
    };
    return stores;
  });
