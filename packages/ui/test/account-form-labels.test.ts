import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { accountMethodOptions } from "../src/contracts/credentials.ts";
import declarations from "./account-form-labels.verifies.ts";

const oauth = (host: string) =>
  ({
    type: "oauth2",
    discover: `https://${host}/api/unstable/mcp-server/mcp`,
    response: {},
  }) as const;

const apiKey = { type: "secrets", label: "API key", fields: {} } as const;

tests(declarations, {
  "distinguishes-oauth-options": property(
    {},
    () =>
      Effect.sync(() => {
        const datadog = {
          name: "Datadog",
          auth: {
            apiKey,
            oauthUs1: oauth("mcp.datadoghq.com"),
            oauthUs3: oauth("mcp.us3.datadoghq.com"),
            oauthUs5: oauth("mcp.us5.datadoghq.com"),
          },
        };
        expect(accountMethodOptions(datadog)).toEqual([
          { name: "oauthUs1", label: "Sign in with Datadog (mcp.datadoghq.com)" },
          { name: "oauthUs3", label: "Sign in with Datadog (mcp.us3.datadoghq.com)" },
          { name: "oauthUs5", label: "Sign in with Datadog (mcp.us5.datadoghq.com)" },
          { name: "apiKey", label: "API key" },
        ]);
        const browser = oauth("sign-in.example.com");
        const service = {
          type: "oauth2",
          grant: "client_credentials",
          tokenUrl: "https://sign-in.example.com/token",
          tokenEndpointAuthMethod: "client_secret_basic",
          scopes: [],
          response: {},
        } as const;
        expect(
          accountMethodOptions({ name: "Example", auth: { apiKey, browser, service } }),
        ).toEqual([
          { name: "browser", label: "Sign in with Example (sign-in.example.com, browser)" },
          { name: "service", label: "Sign in with Example (sign-in.example.com, service)" },
          { name: "apiKey", label: "API key" },
        ]);
        expect(accountMethodOptions({ name: "Example", auth: { apiKey, browser } })).toEqual([
          { name: "browser", label: "Sign in with Example" },
          { name: "apiKey", label: "API key" },
        ]);
      }),
    { runs: 1 },
  ),
});
