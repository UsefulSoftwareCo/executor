import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Effect } from "effect";
import {
  departed,
  onEachHost,
  tokenOf,
  type Ref,
  type TokenHost,
} from "../testing/app-account-tokens.ts";
import declarations from "./app-account-tokens.verifies.ts";

const mine = (host: TokenHost, userId: string = host.person): Ref => ({
  name: "mine",
  owner: { kind: "user", userId },
});
const shared: Ref = { name: "shared", owner: { kind: "app" } };
const both = [
  { name: "mine", owner: "user" },
  { name: "shared", owner: "app" },
];

const refusals = (host: TokenHost, app: string, { name, owner }: Ref) => {
  const url = host.page(app);
  const holder = owner.kind === "app" ? "the app" : `user ${owner.userId}`;
  return {
    unavailable: { reason: "Unavailable", message: `App ${app} is not deployed` },
    notDeclared: {
      reason: "NotDeclared",
      message: `The app declares no ${owner.kind} account "${name}"`,
    },
    notLinked: { reason: "NotLinked", message: `${name} is not linked for ${holder}. ${url}`, url },
    needsReconnection: {
      reason: "NeedsReconnection",
      message: `${name} for ${holder} was refused by the service. ${url}`,
      url,
    },
  };
};

const reject = (host: TokenHost, app: string, account: string) =>
  host.sql`insert into apps_host_account_checks (app, account, generation, status)
    values (${app}, ${account}, 0, 'rejected')`;

const credentialReads = (sent: ReadonlyArray<string>) =>
  sent.flatMap((text, index) =>
    /encrypted_credentials|executor_oauth_grants/u.test(text) ? [index] : [],
  );

const linkCheckedFirst = (signIn?: "fresh") =>
  property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          for (const ref of [mine(host), shared]) {
            const account = yield* host.connect(signIn === undefined ? {} : { signIn });
            yield* host.link(app, ref, account);
            const linked = yield* host.ask(app, ref);
            expect(linked.answer).toEqual(
              signIn === undefined ? tokenOf(account) : { token: "access-0" },
            );
            const lastLinkCheck = linked.sent.findLastIndex((text) =>
              text.includes("from apps_host_account_links"),
            );
            const reads = credentialReads(linked.sent);
            expect(reads[0]).toBeGreaterThan(lastLinkCheck);
            expect(reads).toHaveLength(signIn === undefined ? 1 : 2);

            const unlinking = yield* host.ask(app, ref, {
              before: { statement: /from "executor_apps"/u, run: host.unlink(app, ref, account) },
            });
            expect(unlinking.answer).toEqual(refusals(host, app, ref).notLinked);
            expect(credentialReads(unlinking.sent)).toEqual([]);
          }
        }),
      ),
    { runs: 1 },
  );

const oneRenewal = (
  host: TokenHost,
  claiming: Record<"first" | "second", Effect.Effect<unknown>>,
) =>
  Effect.gen(function* () {
    const app = yield* host.deploy(both);
    yield* host.link(app, shared, yield* host.connect({ signIn: "expired" }));
    let arrived = 0;
    const before = (run: Effect.Effect<unknown>) => ({
      statement: /^update "executor_oauth_grants"/u,
      run: Effect.andThen(
        Effect.sync(() => (arrived += 1)),
        run,
      ),
    });
    const answered = yield* Effect.all(
      [
        host.ask(app, shared, { server: 0, before: before(claiming.first) }),
        host.ask(app, shared, { server: 1, before: before(claiming.second) }),
      ],
      { concurrency: "unbounded" },
    );
    expect(arrived).toBe(2);
    expect(host.refreshes).toEqual(["refresh-0"]);
    expect(answered.map(({ answer }) => answer)).toEqual([
      { token: "access-1" },
      { token: "access-1" },
    ]);
    expect(yield* host.usesOf(app)).toBe(2);
  });

const inOrder = [
  ["undeployed", "unavailable"],
  ["undeclared", "notDeclared"],
  ["unlinked", "notLinked"],
  ["departed", "notLinked"],
  ["rejected", "needsReconnection"],
  ["elsewhere", "notLinked"],
] as const;

const subsetsOf = <A>(all: ReadonlyArray<A>) =>
  all.reduce<ReadonlyArray<ReadonlyArray<A>>>(
    (subsets, each) => [...subsets, ...subsets.map((subset) => [...subset, each])],
    [[]],
  );

tests(declarations, {
  "first-refusal-answers": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          for (const kind of ["user", "app"] as const) {
            const possible = inOrder.filter(
              ([reason]) => reason !== "departed" || host.name === "hosted",
            );
            for (const reasons of subsetsOf(possible)) {
              const has = (name: string) => reasons.some(([reason]) => reason === name);
              const holder = has("departed") ? departed : host.person;
              const ref = kind === "app" ? shared : mine(host, holder);
              const app = yield* host.deploy([
                { name: has("undeclared") ? "other" : ref.name, owner: kind },
              ]);
              if (has("undeployed"))
                yield* host.sql`delete from apps_host_active where app = ${app}`;
              const account = yield* host.connect(has("elsewhere") ? { from: "elsewhere" } : {});
              if (!has("unlinked")) yield* host.link(app, ref, account, holder);
              if (has("rejected")) yield* reject(host, app, account);
              const { answer, sent } = yield* host.ask(app, ref);
              const first = reasons[0];
              const asked = `${host.name} ${kind}: ${reasons.map(([reason]) => reason).join(", ")}`;
              expect(answer, asked).toEqual(
                first === undefined ? tokenOf(account) : refusals(host, app, ref)[first[1]],
              );
              const reads = credentialReads(sent).length;
              if (first?.[0] === "elsewhere") expect(reads, asked).toBeLessThanOrEqual(1);
              else expect(reads, asked).toBe(first === undefined ? 1 : 0);
            }
          }
          const otherKind = yield* host.deploy([{ name: "mine", owner: "app" }]);
          expect((yield* host.ask(otherKind, mine(host))).answer).toEqual(
            refusals(host, otherKind, mine(host)).notDeclared,
          );
          expect((yield* host.ask("app_unknown", shared)).answer).toEqual(
            refusals(host, "app_unknown", shared).unavailable,
          );
        }),
      ),
    { runs: 1 },
  ),
  "pins-choose-the-account": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy([
            { name: "mine", owner: "user", many: true },
            { name: "shared", owner: "app" },
          ]);
          const first = yield* host.connect();
          const second = yield* host.connect();
          const third = yield* host.connect();
          const unlinked = yield* host.connect();
          const ref = mine(host);
          for (const account of [first, second, third]) yield* host.link(app, ref, account);
          yield* host.link(app, shared, first);
          const pinnedTo = (...accounts: ReadonlyArray<string>) => ({
            use: { pins: { by: "connection", accounts } },
          });
          const { notLinked } = refusals(host, app, ref);
          const answers = (asked: Ref, use: Parameters<TokenHost["ask"]>[2]) =>
            Effect.map(host.ask(app, asked, use), ({ answer }) => answer);
          expect(yield* answers(ref, pinnedTo(third, first))).toEqual(tokenOf(third));
          expect(yield* answers(ref, pinnedTo(unlinked, second))).toEqual(tokenOf(second));
          expect(yield* answers(ref, pinnedTo(unlinked))).toEqual(notLinked);
          const naming = { ...ref, accountId: first };
          expect(yield* answers(naming, pinnedTo(second, first))).toEqual(tokenOf(first));
          expect(yield* answers(naming, pinnedTo(second))).toEqual(notLinked);
          expect(yield* answers(naming, pinnedTo())).toEqual(tokenOf(first));
          expect(yield* answers(shared, pinnedTo(unlinked))).toEqual(tokenOf(first));
          expect(
            yield* answers(naming, {
              use: { ...pinnedTo(unlinked).use, hostCaller: "user_someone_else" },
            }),
          ).toEqual(tokenOf(first));
        }),
      ),
    { runs: 1 },
  ),
  "each-slot-gives-its-own-account": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          for (const owner of [mine(host).owner, shared.owner]) {
            const app = yield* host.deploy(
              ["code", "mail", "files"].map((name) => ({ name, owner: owner.kind })),
            );
            const linked = [];
            for (const name of ["code", "mail"]) {
              const account = yield* host.connect();
              yield* host.link(app, { name, owner }, account);
              linked.push({ name, account });
            }
            for (const { name, account } of linked)
              expect((yield* host.ask(app, { name, owner })).answer, name).toEqual(
                tokenOf(account),
              );
            const files = { name: "files", owner };
            expect((yield* host.ask(app, files)).answer).toEqual(
              refusals(host, app, files).notLinked,
            );
          }
        }),
      ),
    { runs: 1 },
  ),
  "departed-member-gets-none": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          if (host.name === "local") return;
          const app = yield* host.deploy(both);
          const account = yield* host.connect();
          const ref = mine(host, departed);
          yield* host.link(app, ref, account);
          yield* host.link(app, mine(host), account);
          const { notLinked } = refusals(host, app, ref);
          expect((yield* host.ask(app, ref)).answer).toEqual(notLinked);
          expect((yield* host.ask(app, mine(host))).answer).toEqual(tokenOf(account));

          const event = (yield* host.unlink(app, ref, account)) ?? "";
          yield* host.startHook(app, event);
          const naming = { ...ref, accountId: account };
          const fromHook = { use: { delivering: event } };
          expect((yield* host.ask(app, naming)).answer).toEqual(notLinked);
          expect((yield* host.ask(app, naming, fromHook)).answer).toEqual(tokenOf(account));
          yield* host.sql`update apps_host_account_events
            set created_at = now() - interval '11 minutes' where id = ${event}`;
          expect((yield* host.ask(app, naming, fromHook)).answer).toEqual(notLinked);
        }),
      ),
    { runs: 1 },
  ),
  "unlinked-account-serves-its-hook": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          for (const ref of [mine(host), shared]) {
            const account = yield* host.connect();
            yield* host.link(app, ref, account);
            const event = (yield* host.unlink(app, ref, account)) ?? "";
            const naming = { ...ref, accountId: account };
            const { notLinked } = refusals(host, app, ref);
            expect((yield* host.ask(app, naming)).answer).toEqual(notLinked);
            yield* host.startHook(app, event);
            expect((yield* host.ask(app, naming)).answer).toEqual(tokenOf(account));
            expect((yield* host.ask(app, ref)).answer).toEqual(notLinked);
            yield* host.sql`update apps_host_account_events
              set delivering_since = now() - interval '31 seconds' where id = ${event}`;
            expect((yield* host.ask(app, naming)).answer).toEqual(notLinked);
          }
        }),
      ),
    { runs: 1 },
  ),
  "rejected-account-needs-reconnection": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          for (const ref of [mine(host), shared]) {
            const account = yield* host.connect();
            yield* host.link(app, ref, account);
            yield* reject(host, app, account);
            expect((yield* host.ask(app, ref)).answer).toEqual(
              refusals(host, app, ref).needsReconnection,
            );
            expect((yield* host.ask(app, ref, { use: { checking: true } })).answer).toEqual(
              tokenOf(account),
            );
            yield* host.sql`update executor_accounts set credential_generation = 1
              where id = ${account}`;
            expect((yield* host.ask(app, ref)).answer).toEqual(tokenOf(account));
          }
        }),
      ),
    { runs: 1 },
  ),
  "retired-one-password-says-what-to-do": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          for (const ref of [mine(host), shared]) {
            const account = yield* host.connect();
            yield* host.link(app, ref, account);
            yield* host.sql`update executor_accounts
              set encrypted_credentials = '\\x02'::bytea || encrypted_credentials
              where id = ${account}`;
            expect((yield* host.ask(app, ref)).answer).toEqual({
              reason: "NeedsReconnection",
              message: `This account used 1Password, which Executor no longer supports. Reconnect it and enter the key. ${host.page(app)}`,
              url: host.page(app),
            });
            yield* reject(host, app, account);
            expect(yield* host.accountsPage(app)).toMatchObject({
              accounts: expect.arrayContaining([
                expect.objectContaining({
                  name: ref.name,
                  links: [
                    expect.objectContaining({
                      account,
                      needsReconnection: true,
                      check: expect.objectContaining({
                        kind: "one_password",
                        message:
                          "This account used 1Password, which Executor no longer supports. Reconnect it and enter the key.",
                      }),
                    }),
                  ],
                }),
              ]),
            });
          }
        }),
      ),
    { runs: 1 },
  ),
  "account-stays-with-its-owner": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const id = yield* host.deploy([
            ...both,
            { name: "calendar", owner: "user", service: "Calendar" },
          ]);
          const theirs = yield* host.connect({ from: "elsewhere" });
          const ours = yield* host.connect();
          yield* host.link(id, shared, theirs);
          const { brokeredAccounts } = host.executor;
          const app = { id, owner: host.owner };
          const refused = (account: string) => ({
            _tag: "AccountNotLinkedToApp",
            app: id,
            account,
          });
          const forLink = (requirement: string, account: typeof ours) =>
            brokeredAccounts.resolveForLink({ app, requirement, account });
          expect((yield* host.ask(id, shared)).answer).toEqual(
            refusals(host, id, shared).notLinked,
          );
          expect(
            yield* Effect.flip(brokeredAccounts.resolve({ app, account: theirs })),
          ).toMatchObject(refused(theirs));
          expect(yield* Effect.flip(forLink("mine", theirs))).toMatchObject(refused(theirs));
          expect(yield* Effect.flip(forLink("calendar", ours))).toMatchObject(refused(ours));
          expect(yield* forLink("mine", ours)).toMatchObject({ account: ours, method: "key" });
        }),
      ),
    { runs: 1 },
  ),
  "link-checked-before-the-credential-is-read": linkCheckedFirst(),
  "link-checked-before-the-sign-in-is-read": linkCheckedFirst("fresh"),
  "unlinked-while-renewing": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          const account = yield* host.connect({ signIn: "expired" });
          yield* host.link(app, shared, account);
          host.whileRefreshing(host.unlink(app, shared, account));
          expect((yield* host.ask(app, shared)).answer).toEqual(
            refusals(host, app, shared).notLinked,
          );
          expect(yield* host.usesOf(app)).toBe(0);
          yield* host.link(app, shared, account);
          expect((yield* host.ask(app, shared)).answer).toEqual({ token: "access-1" });
          expect(host.refreshes).toEqual(["refresh-0"]);
        }),
      ),
    { runs: 1 },
  ),
  "unlinked-while-another-server-renews": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          const account = yield* host.connect({ signIn: "expired" });
          yield* host.link(app, shared, account);
          const renewing = yield* Deferred.make<void>();
          const unlinked = yield* Deferred.make<void>();
          host.whileRefreshing(
            Effect.andThen(Deferred.succeed(renewing, undefined), Deferred.await(unlinked)),
          );
          const onceItWaits = {
            statement: /from "executor_oauth_grants"/u,
            nth: 2,
            run: Effect.andThen(
              host.unlink(app, shared, account),
              Deferred.succeed(unlinked, undefined),
            ),
          };
          const answered = yield* Effect.all(
            [
              host.ask(app, shared, { server: 0 }),
              Effect.andThen(
                Deferred.await(renewing),
                host.ask(app, shared, { server: 1, before: onceItWaits }),
              ),
            ],
            { concurrency: "unbounded" },
          );
          const { notLinked } = refusals(host, app, shared);
          expect(answered.map(({ answer }) => answer)).toEqual([notLinked, notLinked]);
          expect(host.refreshes).toEqual(["refresh-0"]);
          expect(yield* host.usesOf(app)).toBe(0);
        }),
      ),
    { runs: 1 },
  ),
  "late-claim-renews-nothing": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const late = yield* Deferred.make<void>();
          const renewing = yield* Deferred.make<void>();
          host.whileRefreshing(Deferred.succeed(renewing, undefined));
          yield* oneRenewal(host, {
            first: Deferred.await(late),
            second: Effect.andThen(Deferred.succeed(late, undefined), Deferred.await(renewing)),
          });
        }),
      ),
    { runs: 1 },
  ),
  "two-servers-renew-once": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const first = yield* Deferred.make<void>();
          const second = yield* Deferred.make<void>();
          yield* oneRenewal(host, {
            first: Effect.andThen(Deferred.succeed(first, undefined), Deferred.await(second)),
            second: Effect.andThen(Deferred.succeed(second, undefined), Deferred.await(first)),
          });
        }),
      ),
    { runs: 1 },
  ),
  "account-and-service-in-one-read": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          yield* host.link(app, mine(host), yield* host.connect());
          yield* host.link(app, shared, yield* host.connect({ signIn: "fresh" }));
          for (const ref of [mine(host), shared]) {
            const { answer, sent } = yield* host.ask(app, ref);
            expect(answer).toHaveProperty("token");
            expect(
              sent.filter((text) => /encrypted_credentials|executor_providers/u.test(text)),
            ).toHaveLength(1);
          }
        }),
      ),
    { runs: 1 },
  ),
  "no-token-without-its-record": property(
    {},
    () =>
      onEachHost((host) =>
        Effect.gen(function* () {
          const app = yield* host.deploy(both);
          const account = yield* host.connect();
          yield* host.link(app, shared, account);
          yield* host.sql`alter table apps_host_account_uses
            add constraint refuses_every_row check (false) not valid`;
          expect((yield* host.ask(app, shared)).answer).toEqual({
            reason: "Unavailable",
            message: "Executor could not read its saved data",
          });
          yield* host.sql`alter table apps_host_account_uses drop constraint refuses_every_row`;
          expect((yield* host.ask(app, shared)).answer).toEqual(tokenOf(account));
          expect(yield* host.usesOf(app)).toBe(1);
        }),
      ),
    { runs: 1 },
  ),
});
