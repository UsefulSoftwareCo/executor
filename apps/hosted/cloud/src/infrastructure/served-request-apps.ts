import * as Workers from "cloudflare:workers";
import { servedByAppHost } from "@executor-js/apps-host/contracts/page-host-paths";
import { Effect, Option } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { appsFormatPath } from "./apps-platform-paths.ts";
import { rememberedFormats, type RememberedFormat } from "@executor-js/apps-host/format-memo";
import { servedRequest as todaysServedRequest } from "./served-request.today.ts";

export * from "./served-request.today.ts";

interface Control {
  fetch(request: Request): Promise<Response>;
}

const control = (): Control | undefined => {
  const binding = (Workers as unknown as { readonly env?: Record<string, unknown> }).env
    ?.APPS_CONTROL;
  return typeof binding === "object" && binding !== null && "fetch" in binding
    ? (binding as Control)
    : undefined;
};

const formats = rememberedFormats(10_000);

const askFormat = (target: Control, host: string) =>
  Effect.tryPromise(async () => {
    const response = await target.fetch(
      new Request(
        `https://apps-control.internal${appsFormatPath}?host=${encodeURIComponent(host)}`,
      ),
    );
    if (!response.ok) throw new Error(`AppsControl answered ${response.status}`);
    const body = (await response.json()) as { readonly format?: unknown };
    return body.format === "apps-host" || body.format === "today"
      ? (body.format as RememberedFormat)
      : undefined;
  });

const formatOf = (target: Control, host: string) =>
  Effect.suspend(() => {
    const known = formats.get(host);
    if (known !== undefined) return Effect.succeed<RememberedFormat | undefined>(known);
    return askFormat(target, host).pipe(
      Effect.tap((format) =>
        Effect.sync(() => {
          if (format !== undefined) formats.remember(host, format);
        }),
      ),
      Effect.tapError((cause) =>
        formats.reportOnce(() =>
          Effect.logWarning(
            "New-format apps' format check failed; answering that the address is unavailable",
            cause,
          ),
        ),
      ),
      Effect.orElseSucceed(() => "unknown" as const),
    );
  });

const formatUnknown = HttpServerResponse.jsonUnsafe(
  {
    _tag: "AppAddressUnavailable",
    message:
      "Executor could not tell which kind of app this address serves just now. Try again shortly.",
  },
  { status: 503, headers: { "retry-after": "5", "cache-control": "no-store" } },
);

const switched = <A, E, R>(handler: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const target = control();
    const found = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
    if (target === undefined || Option.isNone(found)) return yield* handler;
    const request = found.value;
    const pathname = new URL(request.url, "http://app.internal").pathname;
    const host = request.headers.host;
    if (host === undefined || pathname === appsFormatPath || !servedByAppHost(pathname))
      return yield* handler;
    const format = yield* formatOf(target, host);
    if (format === "unknown") return formatUnknown as unknown as A;
    if (format !== "apps-host") return yield* handler;
    const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
    const answered = yield* Effect.promise(() => target.fetch(web));
    return HttpServerResponse.fromWeb(answered, { raw: true }) as unknown as A;
  });

export const servedRequest = <A, E, R>(handler: Effect.Effect<A, E, R>) =>
  todaysServedRequest(switched(handler));
