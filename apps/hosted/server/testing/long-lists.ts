import { OrganizationId } from "@executor-js/hosted-server/organization";
import { Principal } from "@executor-js/hosted-server/auth";
import { ConnectionId, GrantId } from "@executor-js/mcp-auth";
import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { approvedClient, type SignInHost } from "./approved-client.ts";

const many = 130;
const hundreds = 620;
const Ids = Schema.Array(Schema.Struct({ id: Schema.String }));

const copy = (
  host: SignInHost,
  table: string,
  id: string,
  copies: { readonly tag: string; readonly count: number; readonly change: string },
) =>
  host.query(
    `insert into "${table}" select (jsonb_populate_record(r,
        jsonb_build_object('id', r.id || '-${copies.tag}' || n) || ${copies.change})).*
      from "${table}" r, generate_series(1, $2::int) n where r.id = $1`,
    [id, copies.count],
  );

const person = (host: SignInHost, name: string) =>
  Effect.gen(function* () {
    yield* host.query(`delete from "rateLimit"`);
    const app = yield* approvedClient(host, name);
    const access = yield* app.approve;
    const owner = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ userId: Principal.fields.userId, resource: OrganizationId }),
    )({ userId: app.user, resource: host.team }).pipe(Effect.orDie);
    const only = (table: string) =>
      host
        .query<{ id: string }>(`select id from "${table}" where "userId" = $1`, [app.user])
        .pipe(Effect.map((rows) => rows[0]?.id ?? ""));
    const grant = yield* only("mcpGrant");
    const consent = yield* only("oauthConsent");
    const refresh = yield* only("oauthRefreshToken");
    const issued = yield* only("oauthAccessToken");
    const agents = (
      tag: string,
      count: number,
      kind: { readonly held?: "renewable" | "short" | "ended"; readonly connection?: string } = {},
    ) =>
      Effect.gen(function* () {
        const { held = "renewable", connection } = kind;
        const of = `jsonb_build_object('referenceId', '${grant}-${tag}' || n)`;
        const token = `${of} || jsonb_build_object('token', r.token || '-${tag}' || n${
          held === "ended" ? ", 'revoked', now()" : ""
        })`;
        const through = connection === undefined ? "" : `'connection', '${connection}'`;
        const change = `jsonb_build_object(${through})`;
        yield* copy(host, "mcpGrant", grant, { tag, count, change });
        yield* copy(host, "oauthConsent", consent, { tag, count, change: of });
        if (held !== "short")
          yield* copy(host, "oauthRefreshToken", refresh, { tag, count, change: token });
        yield* copy(host, "oauthAccessToken", issued, {
          tag,
          count,
          change: held === "short" ? `${token} || '{"refreshId": null}'` : token,
        });
      });
    const passes = (count: number) =>
      copy(host, "oauthAccessToken", issued, {
        tag: "pass",
        count,
        change: "jsonb_build_object('token', r.token || '-pass' || n)",
      });
    const listed = host.connections.agents(owner).pipe(
      Effect.orDie,
      Effect.map((agents) => agents.map(({ id }) => id)),
    );
    return { app, access, owner, grant, agents, passes, listed };
  });

export const listsEveryAgent = (host: SignInHost) =>
  Effect.gen(function* () {
    const ana = yield* person(host, "ana");
    yield* ana.agents("ended", 110, { held: "ended" });
    yield* ana.agents("live", 4);
    expect((yield* ana.listed).toSorted(), "beside ended ones").toEqual(
      [ana.grant, ...[1, 2, 3, 4].map((n) => `${ana.grant}-live${n}`)].toSorted(),
    );

    const bo = yield* person(host, "bo");
    yield* bo.passes(many);
    yield* bo.agents("quiet", 1, { held: "short" });
    expect((yield* bo.listed).toSorted(), "beside a busy one").toEqual(
      [bo.grant, `${bo.grant}-quiet1`].toSorted(),
    );

    const cy = yield* person(host, "cy");
    yield* cy.agents("live", hundreds);
    const listed = yield* cy.listed;
    expect(new Set(listed).size).toBe(hundreds + 1);
    expect(yield* cy.listed, "in the same order").toEqual(listed);

    for (const [index, one] of [ana, bo, cy].entries()) {
      const others = [ana, bo, cy].slice(index + 1);
      const agents = yield* one.listed;
      yield* Effect.forEach(agents, (id) =>
        host.connections.revokeAgent(one.owner, GrantId.make(id)),
      );
      expect(yield* one.listed).toEqual([]);
      expect(yield* one.app.works(one.access)).toBe(false);
      for (const other of others) expect(yield* other.app.works(other.access)).toBe(true);
    }
  }).pipe(Effect.orDie);

export const listsEverySavedConnection = (host: SignInHost) =>
  Effect.gen(function* () {
    const { owner, agents, listed } = yield* person(host, "dee");
    const saved = yield* host.connections.create(owner, {
      id: ConnectionId.make("saved"),
      name: "Saved",
      policy: { apps: [] },
    });
    yield* copy(host, "mcpConnection", saved.id, {
      tag: "",
      count: many,
      change: `jsonb_build_object('createdAt', r."createdAt" + (n * 37 % 131) * interval '1 minute')`,
    });
    const names = (yield* host.connections.list(owner)).map(({ id }) => id);
    const inOrder = Array.from({ length: many }, (_, index) => index + 1).toSorted(
      (a, b) => ((a * 37) % 131) - ((b * 37) % 131),
    );
    expect(names).toEqual(["saved", ...inOrder.map((n) => `saved-${n}`)]);

    yield* agents("through", many, { connection: saved.id });
    expect(yield* listed).toHaveLength(many + 1);
    yield* host.connections.revoke(owner, saved.id);
    expect(yield* listed, "after its connection was deleted").toHaveLength(1);
    const left = yield* host.query(
      `select id from "mcpGrant" where connection = $1 and not revoked`,
      [saved.id],
    );
    expect(left).toEqual([]);
  }).pipe(Effect.orDie);

const signedInOften = (host: SignInHost, name: string) =>
  Effect.gen(function* () {
    const one = yield* person(host, name);
    const kept = (where: string) =>
      host
        .query<{ id: string }>(
          `select id from session where "userId" = $1 and ${where} order by "createdAt" desc, id`,
          [one.app.user],
        )
        .pipe(Effect.map((rows) => rows.map(({ id }) => id)));
    const [signIn = ""] = yield* kept("true");
    const others = (tag: string, count: number, ends: string, began: string) =>
      copy(host, "session", signIn, {
        tag,
        count,
        change: `jsonb_build_object('token', r.token || '-${tag}' || n,
          'expiresAt', now() + interval '${ends}', 'createdAt', now() + ${began})`,
      });
    yield* others("long-ended", hundreds, "-2 days", "n * interval '-1 hour'");
    yield* others("just-ended", many, "-10 minutes", "n * interval '-1 second'");
    yield* others("live", hundreds, "1 day", "(n / 100) * interval '-1 minute'");
    const elsewhere = yield* one.app.signInAgain;
    return { ...one, kept, elsewhere };
  });

export const listsEverySignIn = (host: SignInHost) =>
  Effect.gen(function* () {
    yield* signedInOften(host, "gus");
    const { elsewhere, kept } = yield* signedInOften(host, "eli");
    const live = yield* kept(`"expiresAt" > now()`);
    expect(live).toHaveLength(hundreds + 2);
    const listed = yield* elsewhere("/list-sessions").pipe(
      Effect.flatMap(({ answer }) => Schema.decodeUnknownEffect(Ids)(Object.values(answer))),
    );
    expect(listed.map(({ id }) => id)).toEqual(live);
  }).pipe(Effect.orDie);

export const endsEveryOtherSignIn = (host: SignInHost) =>
  Effect.gen(function* () {
    const neighbour = yield* signedInOften(host, "gus");
    const theirs = yield* neighbour.kept("true");
    const { app, access, elsewhere, kept } = yield* signedInOften(host, "eli");
    const all = yield* kept("true");
    const [current] = yield* kept(`"expiresAt" > now()`);
    const endOthers = "/revoke-other-sessions";
    expect((yield* host.browser()(endOthers, {})).status, "without a sign-in").toBe(401);
    const signedOut = yield* host.signInAgain(app.email);
    const [newest] = yield* kept(`"expiresAt" > now()`);
    expect(newest).not.toBe(current);
    yield* host.query(`delete from session where id = $1`, [newest]);
    expect((yield* elsewhere("/get-session")).answer).toHaveProperty("session");
    expect((yield* signedOut(endOthers, {})).status, "after its own sign-in ended").toBe(401);
    expect(yield* kept("true"), "after refused requests").toEqual(all);

    const ended = yield* kept(`"expiresAt" > now() - interval '1 hour' and id <> '${current}'`);
    expect(ended).toHaveLength(hundreds + many + 1);
    const before = host.audits?.length ?? 0;
    expect((yield* elsewhere(endOthers, {})).status).toBe(200);
    expect(yield* kept(`"expiresAt" > now() - interval '1 day'`)).toEqual([current]);
    if (host.audits !== undefined)
      expect(
        host.audits
          .slice(before)
          .map(({ action, by, target }) => `${action} ${by} ${target}`)
          .toSorted(),
      ).toEqual(ended.map((id) => `session.revoke success ${app.user} ${id}`).toSorted());
    expect((yield* elsewhere("/get-session")).answer).toHaveProperty("session");
    expect(yield* app.works(access), "access from an ended sign-in").toBe(false);
    expect(yield* app.works(yield* app.renewed(access)), "after the client renews").toBe(true);
    expect(yield* neighbour.kept("true"), "somebody else's").toEqual(theirs);
    expect(yield* neighbour.app.works(neighbour.access)).toBe(true);
  }).pipe(Effect.orDie);

export const listsEveryWayIn = (lists: Readonly<Record<string, string>>) => (host: SignInHost) =>
  Effect.gen(function* () {
    const { agents, app } = yield* person(host, "hal");
    yield* agents("live", many);
    const consents = yield* app.person("/oauth2/get-consents");
    expect(Object.keys(consents.answer)).toHaveLength(many + 1);
    for (const [table, path] of Object.entries(lists)) {
      yield* host.query(`delete from "${table}" where "userId" = $1`, [app.user]);
      yield* host.query(
        `insert into "${table}" select (jsonb_populate_record(null::"${table}", jsonb_build_object(
              'id', 'way-in-' || n, 'userId', $1::text, 'createdAt', now(), 'updatedAt', now(),
              'accountId', 'way-in-' || n, 'providerId', 'provider-' || n,
              'publicKey', 'key', 'credentialID', 'way-in-' || n, 'counter', 0,
              'deviceType', 'singleDevice', 'backedUp', false))).*
            from generate_series(1, $2::int) n`,
        [app.user, many],
      );
      const { answer } = yield* app.person(path);
      expect(Object.keys(answer), path).toHaveLength(many);
    }
  }).pipe(Effect.orDie);

export const listsEveryOrganization = (host: SignInHost) =>
  Effect.gen(function* () {
    const invitation = yield* host.owner("/organization/invite-member", {
      email: "fay@example.com",
      role: "member",
      organizationId: host.team,
    });
    yield* copy(host, "invitation", String(invitation.answer["id"]), {
      tag: "more",
      count: hundreds,
      change: "jsonb_build_object('email', n || r.email)",
    });
    const invited = yield* host.owner(
      `/organization/list-invitations?organizationId=${encodeURIComponent(host.team)}`,
    );
    expect(Object.keys(invited.answer)).toHaveLength(hundreds + 1);

    yield* copy(host, "organization", host.team, {
      tag: "more",
      count: hundreds,
      change: "jsonb_build_object('slug', r.slug || n)",
    });
    const [membership] = yield* host.query<{ id: string }>(
      `select id from member where "organizationId" = $1 and role = 'owner'`,
      [host.team],
    );
    yield* copy(host, "member", membership?.id ?? "", {
      tag: "more",
      count: hundreds,
      change: `jsonb_build_object('organizationId', r."organizationId" || '-more' || n)`,
    });
    const organizations = yield* host.owner("/organization/list");
    expect(Object.keys(organizations.answer)).toHaveLength(hundreds + 1);
  }).pipe(Effect.orDie);
