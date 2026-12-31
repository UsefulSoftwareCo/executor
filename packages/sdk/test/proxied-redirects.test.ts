import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import {
  credentialFetch,
  credentialKey,
  sealAccounts,
} from "../src/implementation/credential-handles.ts";
import declarations from "./proxied-redirects.verifies.ts";

const longAfterNow = 4_102_444_800_000;

type Accounts = Parameters<typeof sealAccounts>[0];

const accountId = Schema.decodeUnknownSync(Schema.String.pipe(Schema.brand("acc")));

const accountsWith = (key: string): Accounts => ({
  app: {
    service: {
      id: accountId("acc_1"),
      provider: {
        name: "Service",
        hosts: ["service.example"],
        auth: { key: { type: "secrets", label: "Key", fields: {} } },
      },
      method: "key",
      fields: { key },
    },
  },
});

const redirectTo = (held: string, location: (written: string) => string) =>
  Effect.gen(function* () {
    const key = yield* credentialKey("test key");
    const clock = yield* makeControlledClock(longAfterNow);
    const sealed = yield* sealAccounts(accountsWith(held), {
      app: "app_1",
      key: Effect.succeed(key),
    }).pipe(Effect.provideService(Clock.Clock, clock.clock));
    const account = sealed.app["service"];
    const handle =
      account !== undefined && "fields" in account ? String(account.fields["key"]) : "missing";
    const sent: Array<string> = [];
    const response = yield* Effect.promise(() =>
      credentialFetch(
        new Request(`https://service.example/items?api_key=${encodeURIComponent(handle)}`),
        {
          app: "app_1",
          key,
          egress: { refusePrivateAddresses: false, selfOrigin: undefined, privateOrigins: [] },
          send: async (request) => {
            sent.push(new URL(request.url).searchParams.get("api_key") ?? "");
            return new Response(null, {
              status: 302,
              headers: { location: location(encodeURIComponent(held)) },
            });
          },
        },
      ),
    );
    return { sent, response, text: yield* Effect.promise(() => response.text()) };
  });

tests(declarations, {
  "credential-address": property(
    {
      held: Schema.String.check(Schema.isBetweenLength(8, 20), Schema.isPattern(/^[!-~]*$/u)),
      place: Schema.Literals(["query", "path", "user", "twice"]),
    },
    ({ held, place }) =>
      Effect.gen(function* () {
        const { sent, response, text } = yield* redirectTo(
          held,
          (written) =>
            ({
              query: `https://elsewhere.example/items?api_key=${written}`,
              path: `https://elsewhere.example/${written}/items`,
              user: `https://${written}@elsewhere.example/items`,
              twice: `https://elsewhere.example/items?api_key=${encodeURIComponent(written)}`,
            })[place],
        );
        expect(sent).toEqual([held]);
        expect(response.status).toBe(421);
        expect(response.headers.get("location")).toBeNull();
        expect(text).toContain("elsewhere.example");
        expect(text).not.toContain(held);
      }),
  ),
  "other-redirects": property(
    {
      location: Schema.Literals([
        "https://bucket.example/file?X-Signature=0a1b&page=2",
        "https://service.example/moved",
      ]),
    },
    ({ location }) =>
      Effect.gen(function* () {
        const { response } = yield* redirectTo("dummy-credential", () => location);
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe(location);
      }),
  ),
});
