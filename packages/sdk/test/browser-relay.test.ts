import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { relayManagedBrowser } from "../src/implementation/browser-service.ts";
import declarations from "./browser-relay.verifies.ts";

const browser = { url: "https://browser.example/mcp", secret: "s".repeat(32) };
const endpoint = "https://browser.executor.invalid/mcp";
const spoofed = {
  authorization: "Bearer token",
  "content-type": "application/json",
  cookie: "session=1",
  "x-executor-browser-secret": "spoofed",
  "x-executor-app-id": "app_other",
  "x-executor-browser-profile": "acc_other",
  "x-executor-browser-site": "https://other.example/",
  "x-executor-organization": "other",
};

const relay = async (
  request: Request,
  identity: { readonly profile?: string; readonly site?: string; readonly owner?: string },
) => {
  const sent: Request[] = [];
  const response = await relayManagedBrowser(request, {
    app: "app_one",
    ...identity,
    browser,
    send: async (outbound) => {
      sent.push(outbound);
      return new Response(null, { status: 204 });
    },
  });
  return { status: response.status, sent };
};
const headers = async (identity: Parameters<typeof relay>[1]) => {
  const { sent } = await relay(
    new Request(endpoint, { method: "POST", headers: spoofed }),
    identity,
  );
  return Object.fromEntries(sent[0]?.headers ?? []);
};
const forwarded = {
  authorization: "Bearer token",
  "content-type": "application/json",
  "x-executor-browser-secret": browser.secret,
  "x-executor-app-id": "app_one",
};

tests(declarations, {
  identity: property(
    {},
    () =>
      Effect.promise(async () => {
        expect(
          await headers({
            profile: "acc_one",
            site: "https://example.com/",
            owner: "organization:one",
          }),
        ).toEqual({
          ...forwarded,
          "x-executor-browser-profile": "acc_one",
          "x-executor-browser-site": "https://example.com/",
          "x-executor-organization": "one",
        });
        expect(await headers({})).toEqual(forwarded);
      }),
    { runs: 1 },
  ),
  destination: property(
    {},
    () =>
      Effect.promise(async () => {
        for (const url of [
          "http://browser.executor.invalid/mcp",
          "https://browser.executor.invalid:444/mcp",
          "https://browser.executor.invalid/erase",
          "https://browser.executor.invalid/mcp?x=1",
        ])
          expect(await relay(new Request(url, { method: "POST" }), {})).toEqual({
            status: 404,
            sent: [],
          });
        expect(await relay(new Request(endpoint), {})).toEqual({ status: 405, sent: [] });
      }),
    { runs: 1 },
  ),
});
