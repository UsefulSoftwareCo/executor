import { OrganizationId } from "@executor-js/hosted-server";
import { Schema } from "effect";

export const OrganizationEmailsInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("held"),
    organization: OrganizationId,
    deletion: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("erased"),
    organization: OrganizationId,
    sealedName: Schema.String,
    owners: Schema.Array(Schema.String),
  }),
]);
export type OrganizationEmailsInput = typeof OrganizationEmailsInput.Type;

export class OrganizationEmailFailed extends Schema.TaggedError<OrganizationEmailFailed>()(
  "OrganizationEmailFailed",
  { organization: OrganizationId, step: Schema.String },
) {
  override get message() {
    return `An email about deleted organization ${this.organization} was not sent: ${this.step}`;
  }
}
