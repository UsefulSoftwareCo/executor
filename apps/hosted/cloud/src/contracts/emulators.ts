import { Schema } from "effect";
import { isLoopbackHostname } from "@executor-js/utils/url-policy";

export type EmulatorAddresses = "hosted" | "hosted-or-loopback";

const hostedInstance = (url: URL) =>
  url.protocol === "https:" &&
  (url.hostname === "emulators.dev" || url.hostname.endsWith(".emulators.dev"));

const loopbackInstance = (url: URL) =>
  url.protocol === "http:" && url.port !== "" && isLoopbackHostname(url.hostname);

const baseUrl = (addresses: EmulatorAddresses) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) => {
        const url = URL.parse(value);
        return (
          url !== null &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          !value.endsWith("/") &&
          (hostedInstance(url) || (addresses === "hosted-or-loopback" && loopbackInstance(url)))
        );
      },
      {
        message:
          addresses === "hosted"
            ? "Use an HTTPS service instance on emulators.dev"
            : "Use an HTTPS service instance on emulators.dev or an HTTP loopback address with a port",
      },
    ),
  );

const services = (addresses: EmulatorAddresses) => {
  const BaseUrl = baseUrl(addresses);
  const Provider = Schema.Struct({
    baseUrl: BaseUrl,
    clientId: Schema.NonEmptyString,
    clientSecret: Schema.NonEmptyString,
  });
  const GoogleDiscovery = Schema.Struct({
    issuer: BaseUrl,
    authorization_endpoint: BaseUrl,
    token_endpoint: BaseUrl,
    userinfo_endpoint: BaseUrl,
    jwks_uri: BaseUrl,
    id_token_signing_alg_values_supported: Schema.Array(Schema.Literal("RS256")).check(
      Schema.isMinLength(1),
    ),
  });
  const GoogleProvider = Schema.Struct({ ...Provider.fields, discovery: GoogleDiscovery }).check(
    Schema.makeFilter(
      ({ baseUrl, discovery }) =>
        discovery.issuer === baseUrl &&
        [
          discovery.authorization_endpoint,
          discovery.token_endpoint,
          discovery.userinfo_endpoint,
          discovery.jwks_uri,
        ].every((endpoint) => endpoint.startsWith(`${baseUrl}/`)),
    ),
  );
  return Schema.Struct({
    google: GoogleProvider,
    github: Provider,
    mail: Schema.Struct({ baseUrl: BaseUrl, token: Schema.NonEmptyString }),
    company: Schema.Struct({ baseUrl: BaseUrl, token: Schema.NonEmptyString }),
    billing: Schema.Struct({ baseUrl: BaseUrl, token: Schema.NonEmptyString }),
    workos: Schema.Struct({ baseUrl: BaseUrl, token: Schema.NonEmptyString }),
  });
};

export const HostedEmulatedServices = services("hosted");
export const LoopbackEmulatedServices = services("hosted-or-loopback");

export const emulatedServices = (addresses: EmulatorAddresses) =>
  addresses === "hosted" ? HostedEmulatedServices : LoopbackEmulatedServices;

export type EmulatedServices = typeof HostedEmulatedServices.Type;
