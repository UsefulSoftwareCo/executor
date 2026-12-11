import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { endpointsOnAuthOrigin } from "../src/contracts/servers.ts";
import declarations from "./sign-in-endpoints.verifies.ts";

const auth = "https://executor.sh";

const Place = Schema.Literals([
  "auth",
  "dashboard",
  "api",
  "auth on another port",
  "auth without encryption",
  "not a URL",
]);
type Place = typeof Place.Type;

const Layout = Schema.Literals(["one origin", "Cloud's split origins"]);
type Layout = typeof Layout.Type;

const dashboardOf = (layout: Layout) =>
  layout === "one origin" ? auth : "https://app.executor.sh";
const apiOf = (layout: Layout) => (layout === "one origin" ? auth : "https://api.executor.sh");

const endpointAt = (place: Place, layout: Layout, path: string) => {
  switch (place) {
    case "auth":
      return `${auth}${path}`;
    case "dashboard":
      return `${dashboardOf(layout)}${path}`;
    case "api":
      return `${apiOf(layout)}${path}`;
    case "auth on another port":
      return `https://executor.sh:8443${path}`;
    case "auth without encryption":
      return `http://executor.sh${path}`;
    case "not a URL":
      return path;
  }
};

const onAuth = (place: Place, layout: Layout) =>
  place === "auth" || ((place === "dashboard" || place === "api") && layout === "one origin");

interface Places {
  readonly authorize: Place;
  readonly token: Place;
  readonly register: Place;
  readonly revoke: Place | "absent";
}

const metadataAt = (places: Places, layout: Layout) => ({
  issuer: `${auth}/api/auth`,
  authorization_endpoint: endpointAt(places.authorize, layout, "/api/auth/oauth2/authorize"),
  token_endpoint: endpointAt(places.token, layout, "/api/auth/oauth2/token"),
  registration_endpoint: endpointAt(places.register, layout, "/api/auth/oauth2/register"),
  ...(places.revoke === "absent"
    ? {}
    : { revocation_endpoint: endpointAt(places.revoke, layout, "/api/auth/oauth2/revoke") }),
});

const allOnAuth = (places: Places, layout: Layout) =>
  onAuth(places.authorize, layout) &&
  onAuth(places.token, layout) &&
  onAuth(places.register, layout) &&
  (places.revoke === "absent" || onAuth(places.revoke, layout));

tests(declarations, {
  "endpoints-on-the-auth-origin": property(
    {
      layout: Layout,
      authorize: Place,
      token: Place,
      register: Place,
      revoke: Schema.Literals(["absent", ...Place.literals]),
    },
    ({ layout, ...places }) =>
      Effect.sync(() => {
        const origins = { dashboard: dashboardOf(layout), api: apiOf(layout), auth };
        const asCloudPublishes: Places = {
          authorize: "auth",
          token: "auth",
          register: "auth",
          revoke: places.revoke === "absent" ? "absent" : "auth",
        };
        for (const candidate of [places, asCloudPublishes]) {
          const metadata = metadataAt(candidate, layout);
          expect([metadata, endpointsOnAuthOrigin(metadata, origins)]).toEqual([
            metadata,
            allOnAuth(candidate, layout),
          ]);
        }
      }),
    { runs: 80 },
  ),
});
