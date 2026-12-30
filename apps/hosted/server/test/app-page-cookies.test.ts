import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AppId, AppSlug, type App } from "@executor-js/sdk/core";
import { UiUnauthorized } from "apps/ui/contracts";
import { Effect, Layer, Redacted, Schema } from "effect";
import { Headers, HttpServerRequest } from "effect/http";
import { AppUiBaseUrl, HostedAppRuntime, HostedAppSessions } from "../src/contracts/app-ui.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import { OrganizationId, OrganizationSlug } from "../src/contracts/organization.ts";
import { appAddresses } from "../src/implementation/app-addresses.ts";
import { CurrentAppAddressReadForOneRequest, hostedAppUi } from "../src/implementation/app-ui.ts";
import declarations from "./app-page-cookies.verifies.ts";

const app = {
  id: AppId.make("app_5f371fbe-b04b-4de7-a943-2ec1220da303"),
  slug: AppSlug.make("notes"),
} as App;
const organization = { id: OrganizationId.make("org_one"), slug: OrganizationSlug.make("team") };
const signIn = "1".repeat(64);
const session = "__Host-executor_app";
const attempt = `__Host-executor_app_attempt_${signIn}`;
const code = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const other = Schema.String.check(Schema.isPattern(/^[a-z]{1,12}=[a-z0-9]{0,12}$/u));

const trimmedByJavaScript = [
  ..."\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a",
  ..."\u2028\u2029\u202f\u205f\u3000\ufeff",
];

const takenFrom = (cookie: string) =>
  Effect.gen(function* () {
    const read: Array<string> = [];
    const refuse = (value: Redacted.Redacted<string>) =>
      Effect.suspend(() => {
        read.push(Redacted.value(value));
        return Effect.fail(new UiUnauthorized());
      });
    const addresses = appAddresses(
      "https://dashboard.test",
      AppUiBaseUrl.make("https://apps.test"),
    );
    const ui = hostedAppUi(addresses);
    const origin = yield* addresses.origin(app, organization.slug);
    const request = new Request(
      `${origin}/_executor/auth/callback?request=${signIn}&code=${"2".repeat(64)}`,
    );
    const incoming = HttpServerRequest.fromWeb(request).modify({
      headers: Headers.fromInput({ host: new URL(origin).host, cookie }),
    });
    yield* Effect.all([ui.icon, ui.callback]).pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, incoming),
      Effect.provide([
        Layer.mock(HostedAppRuntime, {}),
        Layer.mock(HostedAppSessions, {
          organization: () => Effect.succeed(organization),
          current: (_, token) => refuse(token),
          complete: (_target, _request, _code, proof) => refuse(proof),
        }),
        Layer.succeed(GroupDatabase, Effect.die("Cookies are read before groups")),
        Layer.succeed(HostedExecutor, Effect.die("Cookies are read before apps")),
        Layer.succeed(CurrentAppAddressReadForOneRequest, { organization, app }),
      ]),
    );
    return read;
  });

tests(declarations, {
  "read-by-exact-name": property(
    { first: code, second: code, before: other, after: other },
    ({ first, second, before, after }) =>
      Effect.gen(function* () {
        const own = `${session}=${first}; ${attempt}=${second}`;
        for (const cookie of [own, `${before}; ${own}; ${after}`, `${before};\t${own} ;${after}`])
          expect(yield* takenFrom(cookie), cookie).toEqual([first, second]);
        for (const space of trimmedByJavaScript) {
          for (const cookie of [
            `${space}${session}=${first}; ${space}${attempt}=${second}`,
            `${session}${space}=${first}; ${attempt}${space}=${second}`,
          ]) {
            expect(yield* takenFrom(cookie), JSON.stringify(cookie)).toEqual([]);
            expect(yield* takenFrom(`${cookie}; ${own}`), JSON.stringify(cookie)).toEqual([
              first,
              second,
            ]);
          }
        }
        expect(trimmedByJavaScript.every((space) => space.trim() === "")).toBe(true);
        expect(yield* takenFrom(own.replaceAll("__Host-", "__host-"))).toEqual([]);
        expect(yield* takenFrom(`${own}; ${session}=${second}`)).toEqual([second]);
        expect(yield* takenFrom(`${own}; ${attempt}=${first}`)).toEqual([first]);
        expect(yield* takenFrom(`${before}; ${after}`)).toEqual([]);
      }),
  ),
});
