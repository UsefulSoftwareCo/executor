import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { approvedClient, type ApprovedClient, type SignInHost } from "./approved-client.ts";

const minute = 60;
const hour = 60 * minute;

const person = (host: SignInHost, name: string) =>
  host.query(`delete from "rateLimit"`).pipe(Effect.andThen(approvedClient(host, name)));

export const outlastsAnExpiredSignIn = (host: SignInHost) =>
  Effect.gen(function* () {
    const app = yield* person(host, "bo");
    yield* app.signInEndsIn(20 * minute);
    const first = yield* app.approve;
    expect(first.expires_in).toBe(hour);
    const { answer } = yield* app.renew(first, { scope: "mcp" });
    const bound = { access_token: String(answer["access_token"]) };
    expect(yield* app.works(bound)).toBe(true);
    const last = yield* app.approve;
    yield* app.timePasses(25 * minute);
    expect(yield* app.works(last), "after the sign-in expired").toBe(true);
    expect(yield* app.works(bound), "access that cannot be renewed").toBe(false);
    yield* app.timePasses(34 * minute);
    expect(yield* app.works(last), "in its last minute").toBe(true);
    yield* app.timePasses(2 * minute);
    expect(yield* app.works(last), "after its own hour").toBe(false);
    const renewed = yield* app.renewed(last);
    expect(renewed.expires_in).toBe(hour);
    expect(yield* app.works(renewed), "renewed without a sign-in").toBe(true);
  });

export const renewsWithoutABurst = (host: SignInHost) =>
  Effect.gen(function* () {
    for (const margin of [1 * minute, 5 * minute]) {
      const app = yield* person(host, `early${margin}`);
      yield* app.signInEndsIn(20 * minute);
      let access = yield* app.approve;
      let left = access.expires_in;
      let renewals = 0;
      const step = 20;
      yield* Effect.forEach(
        Array.from({ length: (70 * minute) / step }),
        () =>
          Effect.gen(function* () {
            if (left <= margin) {
              access = yield* app.renewed(access);
              left = access.expires_in;
              renewals += 1;
            }
            expect(yield* app.works(access), `${margin} s early, renewal ${renewals}`).toBe(true);
            yield* app.timePasses(step);
            left -= step;
          }),
        { discard: true },
      );
      expect(renewals, `${margin} s early`).toBe(1);
    }
  });

type Endings = Readonly<Record<string, (app: ApprovedClient) => Effect.Effect<unknown>>>;

const endings: Endings = {
  "sign out": (app) => app.person("/sign-out", {}),
  "sign out of every account here": (app) =>
    app.person("/sign-out", {}, { "x-executor-sign-out-all": "1" }),
  "sign out everywhere else": (app) =>
    Effect.flatMap(app.signInAgain, (elsewhere) => elsewhere("/revoke-other-sessions", {})),
  "sign out everywhere": (app) =>
    Effect.flatMap(app.signInAgain, (elsewhere) => elsewhere("/revoke-sessions", {})),
  "a removed member": ({ host, email }) =>
    host.owner("/organization/remove-member", {
      memberIdOrEmail: email,
      organizationId: host.team,
    }),
  "a removed account": ({ host, user }) => host.removeAccount(user),
  "a revoked connection": ({ host, user }) => host.revokeConnections(user),
  "a sign-in that was cut short": (app) => app.cutShort,
  "a sign-in of another person": ({ host, user }) =>
    host.query(
      `update "oauthAccessToken" set "sessionId" = (select id from session where "userId" <> $1 limit 1)
        where "userId" = $1`,
      [user],
    ),
};

export const everyEndingCancels = (host: SignInHost, more: Endings = {}) =>
  Effect.gen(function* () {
    const expired = (name: string) =>
      Effect.gen(function* () {
        const app = yield* person(host, name);
        yield* app.signInEndsIn(20 * minute);
        const access = yield* app.approve;
        yield* app.timePasses(25 * minute);
        expect(yield* app.works(access), name).toBe(true);
        return { app, access };
      });
    const visited = yield* expired("visited");
    yield* visited.app.person("/get-session");
    expect(yield* visited.app.works(visited.access), "the old browser opens a page").toBe(false);
    const renewed = yield* visited.app.renewed(visited.access);
    expect(yield* visited.app.works(renewed), "and the client renews").toBe(true);

    for (const [index, [name, end]] of Object.entries({ ...more, ...endings }).entries()) {
      const { app, access } = yield* expired(`ana${index}`);
      yield* end(app);
      expect(yield* app.works(access), `after ${name}`).toBe(false);
    }
  });
