import { erasesOverADayLate, organizationsWithoutOwner } from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { recordAs } from "@executor-js/utils/recorded-message";
import { Cause, Effect, Schema } from "effect";
import { reportCloudFailure } from "./error-reporting.ts";

const named = (organizations: ReadonlyArray<string>) =>
  `${organizations.slice(0, 10).join(", ")}${organizations.length > 10 ? ", ..." : ""}`;

class OrganizationEraseLate extends Schema.TaggedError<OrganizationEraseLate>()(
  "OrganizationEraseLate",
  { organizations: Schema.Array(Schema.String) },
) {
  override get message() {
    const { length } = this.organizations;
    return `${length} deleted ${length === 1 ? "organization is or was" : "organizations are or were"} more than a day past the date to be erased: ${named(this.organizations)}`;
  }
}

const onItsOwn = <E, R>(work: Effect.Effect<void, E, R>) =>
  work.pipe(
    Effect.timeout("30 seconds"),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning("A daily check of deleted organizations failed", cause),
    ),
  );

export const reportLateErases = Effect.gen(function* () {
  const sql = yield* Effect.flatten(GroupDatabase);
  const organizations = yield* erasesOverADayLate(sql);
  if (organizations.length === 0) return;
  const late = new OrganizationEraseLate({ organizations });
  yield* reportCloudFailure(Cause.fail(recordAs(late, late.message)));
}).pipe(onItsOwn);

class OrganizationWithoutOwner extends Schema.TaggedError<OrganizationWithoutOwner>()(
  "OrganizationWithoutOwner",
  { organizations: Schema.Array(Schema.String) },
) {
  override get message() {
    const { length } = this.organizations;
    return `${length} ${length === 1 ? "organization has" : "organizations have"} members but no owner: ${named(this.organizations)}`;
  }
}

export const reportMissingOwners = Effect.gen(function* () {
  const sql = yield* Effect.flatten(GroupDatabase);
  const organizations = yield* organizationsWithoutOwner(sql);
  if (organizations.length === 0) return;
  const missing = new OrganizationWithoutOwner({ organizations });
  yield* reportCloudFailure(Cause.fail(recordAs(missing, missing.message)));
}).pipe(onItsOwn);
