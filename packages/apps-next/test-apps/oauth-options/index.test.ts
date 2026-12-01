import { expect, it } from "@effect/vitest";
import { Provider } from "apps";

const declared = {
  name: "Service",
  authorizationUrl: "https://service.example/authorize",
  tokenUrl: "https://service.example/token",
  scopes: ["read"],
} as const;

const accessToken = {
  type: "object",
  properties: { access_token: { type: "string" } },
  required: ["access_token"],
} as const;

const options = [
  ["tokenEndpointAuthMethod", { tokenEndpointAuthMethod: "client_secret_basic" }],
  ["resource", { resource: "https://service.example/api" }],
  ["resource: null", { resource: null }],
  ["scopeSeparator", { scopeSeparator: "," }],
  ["tokenRequestFormat", { tokenRequestFormat: "json" }],
  ["tokenResponse", { tokenResponse: { path: "authed_user" } }],
  ["issuer", { issuer: "https://service.example" }],
  [
    "clientGuide",
    { clientGuide: "Create a client at [the console](https://service.example/apps)." },
  ],
  [
    "pkce: false with a secret client",
    { pkce: false, tokenEndpointAuthMethod: "client_secret_post" },
  ],
] as const satisfies ReadonlyArray<readonly [string, Partial<Provider.OAuth2Options>]>;

for (const [label, option] of options)
  it(`Provider.oauth2's ${label} declares what Provider.make declares with the same key`, () => {
    expect(Provider.oauth2({ ...declared, ...option }).description).toEqual(
      Provider.make({
        name: declared.name,
        auth: {
          oauth: {
            type: "oauth2",
            authorizationUrl: declared.authorizationUrl,
            tokenUrl: declared.tokenUrl,
            scopes: declared.scopes,
            ...option,
            response: accessToken,
          },
        },
      }).description,
    );
  });

it("Provider.oauth2's discovery options declare what Provider.make declares", () => {
  const discovered = {
    discover: "https://service.example",
    authorizationServerMetadataUrl:
      "https://service.example/.well-known/oauth-authorization-server",
  } as const satisfies Partial<Provider.OAuth2Options>;
  expect(Provider.oauth2({ name: "Service", ...discovered }).description).toEqual(
    Provider.make({
      name: "Service",
      auth: { oauth: { type: "oauth2", ...discovered, response: accessToken } },
    }).description,
  );
});

it("Provider.oauth2's machine credential grant declares what Provider.make declares", () => {
  const machine = {
    tokenUrl: "https://service.example/token",
    scopes: ["read"],
    grant: "client_credentials",
    tokenEndpointAuthMethod: "client_secret_basic",
  } as const satisfies Partial<Provider.OAuth2Options>;
  expect(Provider.oauth2({ name: "Service", ...machine }).description).toEqual(
    Provider.make({
      name: "Service",
      auth: { oauth: { type: "oauth2", ...machine, response: accessToken } },
    }).description,
  );
});
