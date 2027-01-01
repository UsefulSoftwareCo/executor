import { OrganizationId } from "@executor-js/hosted-server";
import {
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
} from "../../server/src/implementation/organization-removal-schema.ts";
import { emptyDatabase } from "@executor-js/lab";
import { Cause, Effect, Exit, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { EmailDeliveryFailed, type AuthEmail } from "../src/contracts/email.ts";
import {
  organizationEmailsFor,
  sendOrganizationEmails,
} from "../src/implementation/organization-emails-run.ts";
import { reportsDuring } from "./sent-reports.ts";

const organization = OrganizationId.make("org_gone");
const instance = "org_gone-1";
const day = 24 * 60 * 60 * 1000;

export type WhileWaiting = "nothing" | "restored" | "erased" | "owner-left";

export interface Sent {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface EmailRun {
  readonly sent: ReadonlyArray<Sent>;
  readonly waitedDays: ReadonlyArray<number>;
  readonly reports: ReadonlyArray<string>;
  readonly history: string;
  readonly steps: ReadonlyArray<string>;
}

const shown = ({ to, subject, text }: AuthEmail): Sent => ({
  to,
  subject,
  text: Redacted.value(text),
});

export const emailRun = (options: {
  readonly status: "held" | "erasing" | "running";
  readonly whileWaiting?: WhileWaiting;
  readonly refusing?: string;
  readonly refusal?: "crash";
  readonly leavesWhileSending?: string;
  readonly unreadable?: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    yield* migrateOrganizationRemovalStates;
    yield* sql`create table organization (id text primary key, name text not null, slug text not null)`;
    yield* sql`create table member ("organizationId" text not null, "userId" text not null, role text not null)`;
    yield* sql`create table "user" (id text primary key, name text not null, email text not null, "emailVerified" boolean not null)`;
    yield* sql`insert into organization values (${organization}, 'Gone & Co', 'gone')`;
    yield* sql`insert into "user" values ('usr_ann', 'Ann', 'ann@example.com', true),
      ('usr_bob', '', 'bob@example.com', true), ('usr_cat', 'Cat', 'cat@example.com', false),
      ('usr_dan', 'Dan', 'dan@example.com', true)`;
    yield* sql`insert into member values (${organization}, 'usr_ann', 'owner'),
      (${organization}, 'usr_bob', 'owner'), (${organization}, 'usr_cat', 'owner'),
      (${organization}, 'usr_dan', 'admin')`;
    yield* sql`insert into hosted_organization_removal
      (organization_id, instance_id, status, started_at, erase_at, removed_by)
      values (${organization}, ${instance}, ${options.status}, now(),
        now() + interval '14 days', 'usr_ann')`;
    const sent: Array<Sent> = [];
    const waitedDays: Array<number> = [];
    const meanwhile = Effect.gen(function* () {
      if (options.whileWaiting === "restored") yield* sql`delete from hosted_organization_removal`;
      if (options.whileWaiting === "erased")
        yield* sql`update hosted_organization_removal set status = 'done', finished_at = '2027-01-15T09:30:00Z'`;
      if (options.whileWaiting === "owner-left")
        yield* sql`delete from member where "userId" = 'usr_bob'`;
    }).pipe(Effect.orDie);
    const input = yield* organizationEmailsFor(organization, instance, (name) =>
      Effect.succeed(`sealed ${btoa(name)}`),
    );
    const history: Array<unknown> = [input];
    const steps: Array<string> = [];
    if (options.status === "erasing") {
      yield* sql`delete from member`;
      yield* sql`delete from organization`;
    }
    const reports = yield* reportsDuring(
      input === null
        ? Effect.void
        : sendOrganizationEmails(input, {
            profile: "https://app.executor.example/account/profile",
            openName: (sealed) =>
              Effect.sync(() => (sealed.startsWith("sealed ") ? atob(sealed.slice(7)) : sealed)),
            step: (name, work) =>
              name === options.unreadable
                ? Effect.die("unavailable")
                : work.pipe(
                    Effect.provideService(SqlClient.SqlClient, sql),
                    Effect.retry({ times: 5 }),
                    Effect.onExit((exit) =>
                      Effect.sync(() => {
                        steps.push(name);
                        history.push(
                          Exit.isSuccess(exit) ? exit.value : String(Cause.squash(exit.cause)),
                        );
                      }),
                    ),
                  ),
            sleep: (_name, millis) =>
              Effect.andThen(
                Effect.sync(() => void waitedDays.push(Math.round((millis / day) * 100) / 100)),
                meanwhile,
              ),
            send: (email) =>
              email.to === options.refusing
                ? options.refusal === "crash"
                  ? Effect.die(new Error(`No mailbox for ${email.to}`))
                  : Effect.fail(new EmailDeliveryFailed())
                : Effect.gen(function* () {
                    sent.push(shown(email));
                    if (options.leavesWhileSending !== undefined)
                      yield* sql`delete from member where "userId" = ${options.leavesWhileSending}`;
                  }).pipe(Effect.orDie),
          }),
    );
    return {
      sent,
      waitedDays,
      reports: reports.flatMap(({ exception }) => exception.values.map(({ value }) => value)),
      history: JSON.stringify(history),
      steps,
    } satisfies EmailRun;
  }).pipe(Effect.provide(emptyDatabase()));
