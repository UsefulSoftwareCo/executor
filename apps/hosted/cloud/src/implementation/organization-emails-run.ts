import type { OrganizationId } from "@executor-js/hosted-server";
import { recordAs } from "@executor-js/utils/recorded-message";
import { Cause, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { AuthEmail, SendAuthEmail } from "../contracts/email.ts";
import {
  OrganizationEmailFailed,
  type OrganizationEmailsInput,
} from "../contracts/organization-emails.ts";
import { reportCloudFailure } from "./error-reporting.ts";
import {
  organizationDeletedEmail,
  organizationErasedEmail,
  organizationErasedSoonEmail,
} from "./organization-emails.ts";

export interface OrganizationEmailsRun<R> {
  readonly step: <A>(
    name: string,
    work: Effect.Effect<A, unknown, SqlClient.SqlClient>,
  ) => Effect.Effect<A, unknown, R>;
  readonly sleep: (name: string, millis: number) => Effect.Effect<void, never, R>;
  readonly send: SendAuthEmail;
  readonly openName: (sealed: string) => Effect.Effect<string, unknown>;
  readonly profile: string;
}

const reminderBefore = Duration.toMillis("3 days");
const unreadTries = 24;
const untilErased = [
  ...Array.from({ length: 12 }, () => Duration.toMillis("5 minutes")),
  ...Array.from({ length: 24 * 30 }, () => Duration.toMillis("1 hour")),
];

const Held = Schema.Array(
  Schema.Struct({
    removed_at: Schema.Number,
    erase_at: Schema.Number,
    erased_in: Schema.Number,
  }),
);
const People = Schema.Array(Schema.Struct({ id: Schema.String }));
const Recipients = Schema.Array(
  Schema.Struct({
    email: Schema.String,
    name: Schema.String,
    person: Schema.NullOr(Schema.String),
  }),
);
const Addresses = Schema.Array(Schema.Struct({ email: Schema.String }));
const Statuses = Schema.Array(
  Schema.Struct({ status: Schema.String, finished_at: Schema.NullOr(Schema.Number) }),
);
const Starting = Schema.Array(Schema.Struct({ status: Schema.String, name: Schema.String }));

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

const ownersOf = (sql: SqlClient.SqlClient, organization: OrganizationId) =>
  sql`select "userId" as id from member
    where "organizationId" = ${organization} and role = 'owner' order by "userId"`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(People)),
    Effect.map((rows) => rows.map((row) => row.id)),
  );

// external: Cloudflare keeps what a step returns for weeks, so steps return IDs and dates, and names are read where they are sent.
const readHeld = (organization: OrganizationId, deletion: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [held] = yield* sql`select
        extract(epoch from started_at)::float8 * 1000 as removed_at,
        extract(epoch from erase_at)::float8 * 1000 as erase_at,
        extract(epoch from erase_at - now())::float8 * 1000 as erased_in
      from hosted_organization_removal
      where organization_id = ${organization} and instance_id = ${deletion}
        and status = 'held'`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Held)));
    if (held === undefined) return null;
    return {
      removedAt: held.removed_at,
      eraseAt: held.erase_at,
      owners: yield* ownersOf(sql, organization),
      reminderIn: held.erased_in - reminderBefore,
    };
  });

const ownerWhileHeld = (organization: OrganizationId, deletion: string, owner: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [recipient] = yield* sql`select owner.email, organization.name,
        coalesce(nullif(trim(person.name), ''), person.email) as person
      from hosted_organization_removal removal
      join organization on organization.id = removal.organization_id
      join member on member."organizationId" = organization.id
        and member."userId" = ${owner} and member.role = 'owner'
      join "user" owner on owner.id = member."userId" and owner."emailVerified" = true
      left join "user" person on person.id = removal.removed_by
      where removal.organization_id = ${organization} and removal.instance_id = ${deletion}
        and removal.status = 'held'`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Recipients)));
    return recipient === undefined
      ? null
      : {
          to: recipient.email,
          organization: oneLine(recipient.name),
          person: recipient.person === null ? "An owner" : oneLine(recipient.person),
        };
  });

// external: Cloudflare keeps the error of a failed step for weeks, and one from the mail service can name an address.
const withoutDetails = <A, E, R>(work: Effect.Effect<A, E, R>, failed: OrganizationEmailFailed) =>
  work.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.fail(failed),
    ),
  );

export const sendOrganizationEmails = <R>(
  input: OrganizationEmailsInput,
  { step, sleep, send, openName, profile }: OrganizationEmailsRun<R>,
) =>
  Effect.gen(function* () {
    const { organization } = input;
    const failedAt = (name: string) => new OrganizationEmailFailed({ organization, step: name });
    const orInterrupt = <E>(cause: Cause.Cause<E>, otherwise: Effect.Effect<void, never, R>) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : otherwise;
    // external: the run is replayed after every wait, and a report that is a step of its own is sent once.
    const report = (name: string) => {
      const failed = failedAt(name);
      return step(
        `report-${name}`,
        reportCloudFailure(Cause.fail(recordAs(failed, failed.message))),
      ).pipe(Effect.catchCause((cause) => orInterrupt(cause, Effect.void)));
    };
    const attempt = <A>(
      name: string,
      work: Effect.Effect<A, unknown, SqlClient.SqlClient>,
      otherwise: A,
    ) =>
      step(name, withoutDetails(work, failedAt(name))).pipe(
        Effect.catchCause((cause) => Effect.as(orInterrupt(cause, report(name)), otherwise)),
      );
    const toEach = (
      name: string,
      owners: ReadonlyArray<string>,
      message: (owner: string) => Effect.Effect<AuthEmail | null, unknown, SqlClient.SqlClient>,
    ) =>
      Effect.forEach(
        owners,
        (owner, index) =>
          attempt(
            `${name}-${index + 1}`,
            Effect.gen(function* () {
              const email = yield* message(owner);
              if (email !== null) yield* send(email).pipe(Effect.timeout("15 seconds"));
            }),
            undefined,
          ),
        { discard: true },
      );

    if (input.kind === "held") {
      const { deletion } = input;
      const held = (name: string) =>
        Effect.gen(function* () {
          for (let tries = 1; tries <= unreadTries; tries += 1) {
            const read = yield* attempt(
              tries === 1 ? name : `${name}-${tries}`,
              Effect.map(readHeld(organization, deletion), (found) => ({ found })),
              null,
            );
            if (read !== null) return read.found;
            yield* sleep(`until-${name}-${tries + 1}`, Duration.toMillis("1 hour"));
          }
          return null;
        });
      const deleted = yield* held("read-deleted");
      if (deleted === null) return;
      yield* toEach("deleted", deleted.owners, (owner) =>
        Effect.map(ownerWhileHeld(organization, deletion, owner), (recipient) =>
          recipient === null
            ? null
            : organizationDeletedEmail({ ...deleted, ...recipient, profile }),
        ),
      );
      const waiting = yield* held("read-waiting");
      if (waiting === null || waiting.reminderIn <= 0) return;
      yield* sleep("until-reminder", waiting.reminderIn);
      const due = yield* held("read-erased-soon");
      if (due === null) return;
      yield* toEach("erased-soon", due.owners, (owner) =>
        Effect.map(ownerWhileHeld(organization, deletion, owner), (recipient) =>
          recipient === null
            ? null
            : organizationErasedSoonEmail({ ...due, ...recipient, profile }),
        ),
      );
      return;
    }

    for (const [index, wait] of untilErased.entries()) {
      const erasedAt = yield* attempt(
        `read-erased-${index + 1}`,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [record] = yield* sql`select status,
              extract(epoch from finished_at)::float8 * 1000 as finished_at
            from hosted_organization_removal where organization_id = ${organization}`.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Statuses)),
          );
          return record?.status === "done" ? record.finished_at : null;
        }),
        null,
      );
      if (erasedAt !== null)
        return yield* toEach("erased", input.owners, (owner) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const [person] = yield* sql`select email from "user"
              where id = ${owner} and "emailVerified" = true`.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Addresses)),
            );
            if (person === undefined) return null;
            const name = yield* openName(input.sealedName);
            return organizationErasedEmail({ to: person.email, organization: name, erasedAt });
          }),
        );
      yield* sleep(`until-erased-${index + 1}`, wait);
    }
    yield* report("erased");
  });

export const organizationEmailsFor = <E, R>(
  organization: OrganizationId,
  instance: string,
  sealName: (name: string) => Effect.Effect<string, E, R>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [record] = yield* sql`select removal.status, organization.name
      from hosted_organization_removal removal
      join organization on organization.id = removal.organization_id
      where removal.organization_id = ${organization}
        and removal.instance_id = ${instance}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Starting)),
    );
    if (record?.status === "held")
      return { kind: "held", organization, deletion: instance } as const;
    if (record?.status !== "erasing") return null;
    const owners = yield* ownersOf(sql, organization);
    if (owners.length === 0) return null;
    const sealedName = yield* sealName(oneLine(record.name));
    return { kind: "erased", organization, sealedName, owners } as const;
  });
