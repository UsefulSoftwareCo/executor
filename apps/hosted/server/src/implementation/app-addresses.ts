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

export const appAddresses = (dashboardOrigin: string, baseUrl: AppUiBaseUrl | undefined) => {
  const base = baseUrl === undefined ? undefined : new URL(baseUrl);
  const dashboardHost = new URL(dashboardOrigin).host;
  const originFor = (label: string, slug: OrganizationSlug) =>
    Effect.gen(function* () {
      if (base === undefined) return yield* new UiFailed({ reason: "unavailable" });
      const labels = yield* Schema.decodeUnknownEffect(Schema.Array(AppUiHostnameLabel))([
        label,
        slug,
      ]).pipe(
        Effect.mapError(
          () =>
            new AppUiAddressInvalid({
              reason: label.length > 63 || slug.length > 63 ? "too_long" : "invalid_slug",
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
  const origin = (app: Pick<App, "slug">, slug: OrganizationSlug) => originFor(app.slug, slug);
  const browserOrigin = (
    app: Pick<App, "id" | "slug">,
    slug: OrganizationSlug,
    user: string | undefined,
  ) =>
    Effect.gen(function* () {
      if (user === undefined) return yield* origin(app, slug);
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
      return yield* originFor(label, slug);
    });
  const fromHost = (host: string | undefined) => {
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
    if (labels.length !== 2 || app === undefined) return Option.none();
    return Schema.decodeUnknownOption(Address)({ find: findApp(app), slug, origin: url.origin });
  };
  const signInRedirect = (
    app: Pick<App, "id" | "slug">,
    { target, returnTo }: Pick<typeof AppUiAttempt.Type, "target" | "returnTo">,
    browser: { readonly isolatedUser: string | undefined } | undefined,
  ) =>
    Effect.gen(function* () {
      const canonical = yield* origin(app, target.slug);
      if (canonical !== target.origin) {
        const host = fromHost(new URL(target.origin).host);
        if (
          browser === undefined ||
          Option.isNone(host) ||
          host.value.origin !== target.origin ||
          host.value.slug !== target.slug ||
          !("ids" in host.value.find) ||
          host.value.find.ids[0] !== app.id
        )
          return yield* new UiForbidden();
      }
      const destination =
        browser?.isolatedUser === undefined
          ? canonical
          : yield* browserOrigin(app, target.slug, browser.isolatedUser);
      return target.origin === destination ? undefined : new URL(returnTo, destination).href;
    });
  return {
    dashboardOrigin,
    signInRedirect,
    enabled: base !== undefined,
    origin,
    browserOrigin,
    fromHost,
    ownsHost: (host: string | undefined) =>
      base !== undefined &&
      host !== undefined &&
      host.toLowerCase() !== dashboardHost &&
      (URL.parse(`${base.protocol}//${host}`)?.hostname.endsWith(`.${base.hostname}`) ?? false),
  };
};
