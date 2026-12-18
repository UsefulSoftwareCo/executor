import { OrganizationId } from "@executor-js/hosted-server/organization";
import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import { cloud, type CloudUnavailable, Session, SignedOut } from "../contracts/cloud.ts";

const Identity = Schema.Struct({
  userId: Schema.NonEmptyString,
  email: Schema.String,
  organization: OrganizationId,
  slug: Schema.NonEmptyString,
});
type Identity = typeof Identity.Type;

const Workspace = Schema.Struct({ ...Identity.fields, id: Schema.NonEmptyString });
export type Workspace = typeof Workspace.Type;
const Index = Schema.Struct({
  active: Schema.NullOr(Schema.NonEmptyString),
  identities: Schema.Array(Workspace),
}).check(
  Schema.makeFilter(
    ({ active, identities }) =>
      (active === null || identities.some((entry) => entry.id === active)) &&
      new Set(identities.map((entry) => entry.id)).size === identities.length,
  ),
);
type Index = typeof Index.Type;
const empty: Index = { active: null, identities: [] };
const view = ({ active, identities }: Index) => ({
  active: identities.find((entry) => entry.id === active) ?? null,
  identities,
});
export type Accounts = ReturnType<typeof view>;
const sameIdentity = (a: Identity, b: Identity) =>
  a.userId === b.userId && a.organization === b.organization;

class StorageFailure extends Schema.TaggedError<StorageFailure>()("StorageFailure", {}) {}
const failure = () => new StorageFailure();
const stored = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: failure });
const indexKey = "executor.session";
const grantKey = (id: string) => `executor.grant.${id}`;
const refreshMarginMs = 60_000;

type Services = {
  read: (key: string) => Promise<string | null>;
  write: (key: string, value: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
  newId: () => string;
  refresh: (session: Session) => Effect.Effect<Session, CloudUnavailable | SignedOut>;
  context: (session: Session) => Effect.Effect<Identity, CloudUnavailable | SignedOut>;
  revoke: (session: Session) => Effect.Effect<void>;
};

export const makeIdentities = (services: Services) => {
  // external: Cloud rotates refresh tokens. A concurrent refresh would spend the same token twice.
  const locked = Semaphore.withPermits(Semaphore.makeUnsafe(1), 1);
  const write = (key: string, value: Session | Index) =>
    stored(() => services.write(key, JSON.stringify(value)));
  const remove = (key: string) => stored(() => services.remove(key));
  const read = (key: string) => stored(() => services.read(key));
  const readIndex = read(indexKey).pipe(
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeed(empty)
        : Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Union([Index, Session])))(
            raw,
          ).pipe(Effect.mapError(failure)),
    ),
  );
  const index = readIndex.pipe(
    Effect.flatMap((saved) =>
      "identities" in saved ? Effect.succeed(saved) : Effect.fail(failure()),
    ),
  );
  const fresh = (key: string, saved: Session) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (saved.expiresAt > now + refreshMarginMs) return saved;
      const rotated = yield* services.refresh(saved);
      yield* write(key, rotated);
      return rotated;
    });
  const grant = (id: string) =>
    Effect.gen(function* () {
      const key = grantKey(id);
      const raw = yield* read(key);
      const saved = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Session))(raw).pipe(
        Effect.mapError(failure),
      );
      return yield* fresh(key, saved);
    });
  const revoke = (id: string) =>
    grant(id).pipe(
      Effect.flatMap(services.revoke),
      Effect.catchTag(["SignedOut", "CloudUnavailable"], () => Effect.void),
    );
  const save = (accounts: Index) => write(indexKey, accounts).pipe(Effect.as(view(accounts)));
  const add = (accounts: Index, session: Session) =>
    Effect.gen(function* () {
      const identity = yield* services.context(session);
      const previous = accounts.identities.find((item) => sameIdentity(identity, item));
      const id = services.newId();
      const entry = { ...identity, id };
      yield* write(grantKey(id), session);
      const updated = yield* save({
        active: id,
        identities: [...accounts.identities.filter((item) => item !== previous), entry],
      }).pipe(Effect.tapError(() => remove(grantKey(id))));
      if (previous) {
        yield* revoke(previous.id);
        yield* remove(grantKey(previous.id));
      }
      return updated;
    });
  const forget = (accounts: Index, id: string) =>
    Effect.gen(function* () {
      if (!accounts.identities.some((entry) => entry.id === id)) return view(accounts);
      const updated = yield* save({
        active: accounts.active === id ? null : accounts.active,
        identities: accounts.identities.filter((entry) => entry.id !== id),
      });
      yield* remove(grantKey(id));
      return updated;
    });
  const select = (accounts: Index, id: string) =>
    Effect.gen(function* () {
      const previous = accounts.identities.find((entry) => entry.id === id);
      if (!previous) return yield* new SignedOut();
      const identity = yield* services.context(yield* grant(id));
      if (!sameIdentity(previous, identity)) return yield* new SignedOut();
      return yield* save({
        active: id,
        identities: accounts.identities.map((entry) =>
          entry === previous ? { ...identity, id } : entry,
        ),
      });
    }).pipe(Effect.catchTag("SignedOut", () => forget(accounts, id)));
  const restore = Effect.gen(function* () {
    const saved = yield* readIndex;
    if ("identities" in saved)
      return saved.active === null ? view(saved) : yield* select(saved, saved.active);
    // external: SecureStore writes one key at a time. Keep the original session valid until the new index replaces it.
    return yield* fresh(indexKey, saved).pipe(
      Effect.flatMap((session) => add(empty, session)),
      Effect.catchTag("SignedOut", () => remove(indexKey).pipe(Effect.as(view(empty)))),
    );
  });
  return {
    restore: locked(restore),
    add: (session: Session) =>
      locked(index.pipe(Effect.flatMap((accounts) => add(accounts, session)))),
    select: (id: string) => locked(index.pipe(Effect.flatMap((accounts) => select(accounts, id)))),
    session: (id: string) =>
      locked(
        index.pipe(
          Effect.flatMap((accounts) =>
            accounts.active === id ? grant(id) : Effect.fail(new SignedOut()),
          ),
        ),
      ),
    forget: (id: string) =>
      locked(
        index.pipe(
          Effect.flatMap((accounts) =>
            accounts.active === id ? forget(accounts, id) : Effect.succeed(view(accounts)),
          ),
        ),
      ),
    signOut: (id: string) =>
      locked(
        Effect.gen(function* () {
          const accounts = yield* index;
          if (!accounts.identities.some((entry) => entry.id === id)) return view(accounts);
          yield* revoke(id);
          return yield* forget(accounts, id);
        }),
      ),
  };
};

export const approvalPage = (workspace: Workspace, run: string) => {
  const query = new URLSearchParams({
    expectedUserId: workspace.userId,
    expectedOrganization: workspace.organization,
  });
  return `${cloud.dashboard}/org/${encodeURIComponent(workspace.slug)}/approvals/${encodeURIComponent(run)}?${query}`;
};

export const appDestination = (workspace: Workspace, grant: string | undefined, app: string) =>
  grant === workspace.id && typeof app === "string" && app.length > 0 ? { app, grant } : null;

const recipient = { userId: Schema.NonEmptyString, organization: OrganizationId };
const targetId = Schema.NonEmptyString.check(
  Schema.makeFilter((id) => id !== "." && id !== ".." && !id.includes("/") && !id.includes("\\")),
);
const Notification = Schema.Union([
  Schema.Struct({ ...recipient, kind: Schema.Literal("app"), app: targetId }),
  Schema.Struct({ ...recipient, kind: Schema.Literal("approval"), run: targetId }),
]);

export const notificationDestination = (workspace: Workspace, data: unknown) => {
  const decoded = Schema.decodeUnknownOption(Notification)(data);
  if (Option.isNone(decoded)) return null;
  const target = decoded.value;
  if (target.userId !== workspace.userId || target.organization !== workspace.organization)
    return null;
  return target.kind === "app"
    ? { kind: "app" as const, params: { app: target.app, grant: workspace.id } }
    : { kind: "approval" as const, url: approvalPage(workspace, target.run) };
};
