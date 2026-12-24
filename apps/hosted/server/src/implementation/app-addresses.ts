import { AppSlug, HttpUrl, type App } from "@executor-js/sdk/core";
import { UiFailed } from "apps/ui/contracts";
import { Effect, Option, Schema } from "effect";
import {
  AppUiAddressInvalid,
  AppUiHostnameLabel,
  type AppUiBaseUrl,
  type AppUiHostFormat,
} from "../contracts/app-ui.ts";
import { OrganizationSlug } from "../contracts/organization.ts";

interface HostLabels {
  readonly write: (app: string, organization: string) => ReadonlyArray<string>;
  readonly read: (
    labels: ReadonlyArray<string>,
  ) => readonly [app: string, organization: string] | undefined;
}

const flatSeparator = "--";

const hostLabels: Readonly<Record<AppUiHostFormat, HostLabels>> = {
  nested: {
    write: (app, organization) => [app, organization],
    read: ([app, organization, ...rest]) =>
      app === undefined || organization === undefined || rest.length > 0
        ? undefined
        : [app, organization],
  },
  flat: {
    write: (app, organization) => [`${app}${flatSeparator}${organization}`],
    read: ([label, ...rest]) => {
      const end = label?.lastIndexOf(flatSeparator) ?? -1;
      return label === undefined || rest.length > 0 || end === -1
        ? undefined
        : [label.slice(0, end), label.slice(end + flatSeparator.length)];
    },
  },
};

export const appAddresses = (
  dashboardOrigin: string,
  baseUrl: AppUiBaseUrl | undefined,
  format: AppUiHostFormat = "nested",
) => {
  const { read, write } = hostLabels[format];
  const base = baseUrl === undefined ? undefined : new URL(baseUrl);
  const dashboardHost = new URL(dashboardOrigin).host;
  const origin = (app: Pick<App, "slug">, slug: OrganizationSlug) =>
    Effect.gen(function* () {
      if (base === undefined) return yield* new UiFailed({ reason: "unavailable" });
      const wanted = write(app.slug, slug);
      const labels = yield* Schema.decodeUnknownEffect(Schema.Array(AppUiHostnameLabel))(
        wanted,
      ).pipe(
        Effect.mapError(
          () =>
            new AppUiAddressInvalid({
              reason: wanted.some((label) => label.length > 63) ? "too_long" : "invalid_slug",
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
    const names = read(url.hostname.slice(0, -suffix.length).split("."));
    if (names === undefined) return Option.none();
    return Option.flatMap(
      Schema.decodeUnknownOption(Schema.Array(AppUiHostnameLabel))(names),
      ([app, slug]) => {
        return Schema.decodeUnknownOption(
          Schema.Struct({
            find: Schema.Struct({ slug: AppSlug }),
            slug: OrganizationSlug,
            origin: HttpUrl,
          }),
        )({ find: { slug: app }, slug, origin: url.origin });
      },
    );
  };
  return {
    dashboardOrigin,
    enabled: base !== undefined,
    origin,
    fromHost,
    ownsHost: (host: string | undefined) =>
      base !== undefined &&
      host !== undefined &&
      host.toLowerCase() !== dashboardHost &&
      (URL.parse(`${base.protocol}//${host}`)?.hostname.endsWith(`.${base.hostname}`) ?? false),
  };
};
