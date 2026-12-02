import type { Journey } from "../contracts/journey.ts";

export const oauth = {
  id: "api-connect.oauth-local",
  feature: "accounts.connect-oauth",
  surface: "local-api",
  title:
    "Local's API starts an OAuth connection and returns the service's sign-in address; signing in there saves the account",
  instance: "local",
  provider: "github",
  browser: "local-web",
  proves: ["accounts.connect-oauth/api-oauth-start"],
  checkpoints: [
    {
      id: "returned",
      behavior: "accounts.connect-oauth/api-oauth-start",
      caption: "After signing in at the address the API returned, the app lists the new account",
    },
  ],
} as const satisfies Journey;

export const clients = {
  id: "api-connect.clients-local",
  feature: "accounts.oauth-clients",
  surface: "local-api",
  title:
    "Local's API registers, lists, updates and removes an OAuth client, and a sign-in started with the registered client saves the account",
  instance: "local",
  provider: "github",
  browser: "local-web",
  proves: ["accounts.oauth-clients/api-register"],
  checkpoints: [
    {
      id: "returned",
      behavior: "accounts.oauth-clients/api-register",
      caption:
        "Signing in with the client registered through the API comes back to Executor connected",
    },
  ],
} as const satisfies Journey;

const onCloud = { instance: "cloud", person: "signed-in", leavesOut: ["managed-app"] } as const;
const onSelfHost = {
  instance: "self-host",
  person: "signed-in",
  npmRegistry: "stand-in",
  leavesOut: ["managed-app"],
} as const;

export const oauthHosted = {
  cloud: {
    ...oauth,
    ...onCloud,
    id: "api-connect.oauth-cloud",
    surface: "cloud-api",
    browser: "cloud-web",
    title:
      "Cloud's API starts an OAuth connection and returns the service's sign-in address; signing in there saves the account",
  },
  selfHost: {
    ...oauth,
    ...onSelfHost,
    id: "api-connect.oauth-self-host",
    surface: "self-host-api",
    browser: "self-host-web",
    title:
      "Self-host's API starts an OAuth connection and returns the service's sign-in address; signing in there saves the account",
  },
} as const satisfies Readonly<Record<string, Journey>>;

export const clientsHosted = {
  cloud: {
    ...clients,
    ...onCloud,
    id: "api-connect.clients-cloud",
    surface: "cloud-api",
    browser: "cloud-web",
    title:
      "Cloud's API registers, lists, updates and removes an OAuth client, and a sign-in started with the registered client saves the account",
  },
  selfHost: {
    ...clients,
    ...onSelfHost,
    id: "api-connect.clients-self-host",
    surface: "self-host-api",
    browser: "self-host-web",
    title:
      "Self-host's API registers, lists, updates and removes an OAuth client, and a sign-in started with the registered client saves the account",
  },
} as const satisfies Readonly<Record<string, Journey>>;

export const declared: ReadonlyArray<Journey> = [
  oauth,
  clients,
  oauthHosted.cloud,
  oauthHosted.selfHost,
  clientsHosted.cloud,
  clientsHosted.selfHost,
];
