import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ConfigProvider, Effect, Exit, Option, Schema } from "effect";
import { cloudEmulators } from "../src/infrastructure/emulators.ts";
import declarations from "./emulators.verifies.ts";

const discovery = (base: string) => ({
  issuer: base,
  authorization_endpoint: `${base}/o/oauth2/v2/auth`,
  token_endpoint: `${base}/oauth2/token`,
  userinfo_endpoint: `${base}/oauth2/v2/userinfo`,
  jwks_uri: `${base}/oauth2/v3/certs`,
  id_token_signing_alg_values_supported: ["RS256"],
});

const services = (base: (service: string) => string) => ({
  google: {
    baseUrl: base("google"),
    clientId: "client",
    clientSecret: "secret",
    discovery: discovery(base("google")),
  },
  github: { baseUrl: base("github"), clientId: "client", clientSecret: "secret" },
  mail: { baseUrl: base("resend"), token: "token" },
  company: { baseUrl: base("context"), token: "token" },
  billing: { baseUrl: base("autumn"), token: "token" },
  workos: { baseUrl: base("workos"), token: "token" },
});

const standIns = {
  loopback: services((service) => `http://127.0.0.1:${4000 + service.length}`),
  "emulators.dev": services((service) => `https://${service}.lab.emulators.dev`),
} as const;

const places = {
  "loopback origin": { BETTER_AUTH_URL: "http://localhost:5395" },
  "loopback address origin": { BETTER_AUTH_URL: "http://127.0.0.1:4400" },
  "test-e2e- stage": { ALCHEMY_STAGE: "test-e2e-lab" },
  "other test stage": { ALCHEMY_STAGE: "test-preview" },
  "public origin": { BETTER_AUTH_URL: "https://executor.sh" },
  "public origin on a production stage": {
    BETTER_AUTH_URL: "https://executor.sh",
    ALCHEMY_STAGE: "v2",
  },
  "loopback origin on a test-e2e- stage": {
    BETTER_AUTH_URL: "http://localhost:5395",
    ALCHEMY_STAGE: "test-e2e-lab",
  },
} as const;
type Place = keyof typeof places;

const loopback = new Set<Place>(["loopback origin", "loopback address origin"]);
const e2eStage = new Set<Place>(["test-e2e- stage", "loopback origin on a test-e2e- stage"]);

tests(declarations, {
  "never-on-production": property(
    {
      place: Schema.Literals(Object.keys(places) as Array<Place>),
      kind: Schema.Literals(["loopback", "emulators.dev"]),
    },
    ({ place, kind }) =>
      Effect.gen(function* () {
        const exit = yield* cloudEmulators.pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromUnknown({
              ...places[place],
              EXECUTOR_EMULATORS: JSON.stringify(standIns[kind]),
            }),
          ),
          Effect.exit,
        );
        const accepted = loopback.has(place) || (e2eStage.has(place) && kind === "emulators.dev");
        expect(Exit.isSuccess(exit) && Option.isSome(exit.value)).toBe(accepted);
      }),
  ),
});
