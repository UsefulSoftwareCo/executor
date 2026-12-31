import { AppId, AppSlug, HttpUrl, type App } from "@executor-js/sdk/core";
import { UiFailed, UiForbidden } from "apps/ui/contracts";
import { Effect, Option, Schema } from "effect";
import {
  AppUiAddressInvalid,
  AppUiHostnameLabel,
  type AppUiBaseUrl,
  type AppUiAttempt,
} from "../contracts/app-ui.ts";
import { OrganizationSlug } from "../contracts/organization.ts";

// external: DNS labels have 63 bytes. A UUID and 96-bit digest fit under the team's existing TLS wildcard.
const browserLabel = /^u--([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})[a-f0-9]{24}$/u;
export const isIsolated = (label: string) => browserLabel.test(label);
const findApp = (label: string) => {
  const parts = browserLabel.exec(label);
  return parts === null ? { slug: label } : { ids: [`app_${parts[1]}`] };
};
const Address = Schema.Struct({
  find: Schema.Union([
    Schema.Struct({ slug: AppSlug }),
    Schema.Struct({ ids: Schema.Tuple([AppId]) }),
  ]),
  slug: OrganizationSlug,
  origin: HttpUrl,
});
const FlatAddress = Schema.Struct({
  find: Schema.Struct({ ids: Schema.Tuple([AppId]) }),
  flat: AppUiHostnameLabel,
  origin: HttpUrl,
});
export const HostAddress = Schema.Union([Address, FlatAddress]);
export type HostAddress = typeof HostAddress.Type;

const codeLength = 25;
const flatNameLength = 63 - 2 - codeLength;
const flatLabel = /^[a-z0-9][a-z0-9-]*--([a-z0-9]{25})$/u;
const appUuid = /^app_([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/u;
const largestId = (1n << 128n) - 1n;
const codeOf = (id: string) => {
  const uuid = appUuid.exec(id)?.[1];
  return uuid === undefined
    ? undefined
    : BigInt(`0x${uuid.replaceAll("-", "")}`)
        .toString(36)
        .padStart(codeLength, "0");
};
const idOfCode = (code: string) => {
  let value = 0n;
  for (const digit of code) value = value * 36n + BigInt(Number.parseInt(digit, 36));
  if (value > largestId) return undefined;
  const hex = value.toString(16).padStart(32, "0");
  return `app_${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const flatId = (label: string) => {
  const isolated = browserLabel.exec(label);
  if (isolated !== null) return `app_${isolated[1]}`;
  const code = flatLabel.exec(label)?.[1];
  return code === undefined ? undefined : idOfCode(code);
};

export const appAddresses = (
  dashboardOrigin: string,
  baseUrl: AppUiBaseUrl | undefined,
  { flat = false }: { readonly flat?: boolean } = {},
) => {
  const base = baseUrl === undefined ? undefined : new URL(baseUrl);
  const dashboardHost = new URL(dashboardOrigin).host;
  const originOf = (parts: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (base === undefined) return yield* new UiFailed({ reason: "unavailable" });
      const labels = yield* Schema.decodeUnknownEffect(Schema.Array(AppUiHostnameLabel))(
        parts,
      ).pipe(
        Effect.mapError(
          () =>
            new AppUiAddressInvalid({
              reason: parts.some((part) => part.length > 63) ? "too_long" : "invalid_slug",
            }),
        ),
      );
      const url = new URL(base);
      const hostname = `${labels.join(".")}.${base.hostname}`;
      url.hostname = hostname;
      if (url.hostname !== hostname)
        return yield* new AppUiAddressInvalid({ reason: "invalid_slug" });
      if (url.hostname.length > 253) return yield* new AppUiAddressInvalid({ reason: "too_long" });
      return HttpUrl.make(url.origin);
    });
  const origin = (app: Pick<App, "slug">, slug: OrganizationSlug) => originOf([app.slug, slug]);
  const flatName = (app: Pick<App, "id" | "slug">) => {
    const code = codeOf(app.id);
    if (code === undefined) return undefined;
    // external: browsers read a label that starts with `xn--` as an encoded international name.
    const name = /^xn(?:--|$)/u.test(app.slug) ? `app-${app.slug}` : app.slug;
    return `${name.slice(0, flatNameLength).replace(/-+$/u, "")}--${code}`;
  };
  const flatOrigin = (app: Pick<App, "id" | "slug">) => {
    const name = flatName(app);
    return name === undefined
      ? Effect.fail(new AppUiAddressInvalid({ reason: "invalid_slug" }))
      : originOf([name]);
  };
  const isolatedOrigin = (app: Pick<App, "id">, slug: OrganizationSlug | undefined, user: string) =>
    Effect.gen(function* () {
      const hash = yield* Effect.tryPromise({
        try: () =>
          crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([app.id, user]))),
        catch: () => new UiFailed({ reason: "unavailable" }),
      });
      const suffix = Array.from(new Uint8Array(hash, 0, 12), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const label = `u--${app.id.slice(4)}${suffix}`;
      const lookup = findApp(label);
      if (lookup.ids?.[0] !== app.id)
        return yield* new AppUiAddressInvalid({ reason: "invalid_slug" });
      return yield* originOf(slug === undefined ? [label] : [label, slug]);
    });
  const browserOrigin = (
    app: Pick<App, "id" | "slug">,
    slug: OrganizationSlug | undefined,
    user: string | undefined,
  ) =>
    user !== undefined
      ? isolatedOrigin(app, slug, user)
      : slug === undefined
        ? flatOrigin(app)
        : origin(app, slug);
  const fromHost = (host: string | undefined): Option.Option<HostAddress> => {
    if (base === undefined || host === undefined) return Option.none();
    const url = URL.parse(`${base.protocol}//${host}`);
    const suffix = `.${base.hostname}`;
    if (
      url === null ||
      url.host !== host.toLowerCase() ||
      url.port !== base.port ||
      !url.hostname.endsWith(suffix)
    )
      return Option.none();
    const labels = url.hostname.slice(0, -suffix.length).split(".");
    const [app, slug] = labels;
    if (app === undefined) return Option.none();
    const read = Schema.decodeUnknownOption(HostAddress);
    if (flat && labels.length === 1)
      return read({
        find: { ids: [flatId(app)] },
        flat: app,
        origin: url.origin,
      });
    if (labels.length !== 2) return Option.none();
    return read({ find: findApp(app), slug, origin: url.origin });
  };
  const signInRedirect = (
    app: Pick<App, "id" | "slug">,
    { target, returnTo }: Pick<typeof AppUiAttempt.Type, "target" | "returnTo">,
    browser: { readonly isolatedUser: string | undefined } | undefined,
  ) =>
    Effect.gen(function* () {
      const host = fromHost(new URL(target.origin).host);
      const slug = Option.isSome(host) && "flat" in host.value ? undefined : target.slug;
      const canonical = yield* browserOrigin(app, slug, undefined);
      if (
        browser === undefined &&
        Option.isSome(host) &&
        "flat" in host.value &&
        host.value.origin === target.origin &&
        host.value.find.ids[0] === app.id &&
        !isIsolated(host.value.flat)
      )
        return undefined;
      if (canonical !== target.origin) {
        if (
          browser === undefined ||
          Option.isNone(host) ||
          host.value.origin !== target.origin ||
          ("slug" in host.value && host.value.slug !== target.slug) ||
          !("ids" in host.value.find) ||
          host.value.find.ids[0] !== app.id
        )
          return yield* new UiForbidden();
      }
      const destination =
        browser?.isolatedUser === undefined
          ? canonical
          : yield* browserOrigin(app, slug, browser.isolatedUser);
      return target.origin === destination ? undefined : new URL(returnTo, destination).href;
    });
  return {
    dashboardOrigin,
    signInRedirect,
    enabled: base !== undefined,
    origin,
    flatOrigin,
    browserOrigin,
    isolatedOrigin,
    fromHost,
    ownsHost: (host: string | undefined) =>
      base !== undefined &&
      host !== undefined &&
      host.toLowerCase() !== dashboardHost &&
      (URL.parse(`${base.protocol}//${host}`)?.hostname.endsWith(`.${base.hostname}`) ?? false),
  };
};
