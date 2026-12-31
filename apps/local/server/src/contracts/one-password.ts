import { CredentialReference } from "@executor-js/sdk";
import { Context, Duration, Schema } from "effect";

export const onePasswordSource = "1password";

export const OnlyKeptValues = Context.Reference<boolean>("local/OnlyKeptOnePasswordValues", {
  defaultValue: () => false,
});

export const onePasswordLimits = {
  // external: 1Password has asked programs without a terminal for every command, its approval ends after ten minutes without use, and some plans allow a service account 1,000 requests a day.
  valueLife: {
    usual: Duration.minutes(1),
    asked: Duration.minutes(10),
    service: Duration.minutes(5),
  },
  askedAfter: Duration.seconds(2),
  answerTime: Duration.seconds(45),
  quietTime: Duration.seconds(30),
  refusedTime: Duration.seconds(30),
  readTogether: 50,
} as const;

export const OnePasswordConnection = Schema.String.check(
  // oxlint-disable-next-line no-control-regex
  Schema.isPattern(/^(?:account:[^\u0000-\u001f\u007f]{1,256}|service:[0-9a-f-]{36})$/u),
);

export const OnePasswordReference = Schema.String.check(
  Schema.isPattern(/^op:\/\/[A-Za-z0-9_. -]+(?:\/[A-Za-z0-9_. -]+){2,3}$/u),
);

export const OnePasswordStatus = Schema.Struct({
  available: Schema.Boolean,
  usable: Schema.Boolean,
});
export const OnePasswordLogin = Schema.Struct({
  connection: OnePasswordConnection,
  kind: Schema.Literals(["account", "service"]),
  label: Schema.String,
});
export type OnePasswordLogin = typeof OnePasswordLogin.Type;
export const OnePasswordItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  vault: Schema.Struct({ id: Schema.String, name: Schema.String }),
});
export type OnePasswordItem = typeof OnePasswordItem.Type;
export const OnePasswordField = Schema.Struct({
  label: Schema.String,
  section: Schema.NullOr(Schema.String),
  concealed: Schema.Boolean,
  pointer: CredentialReference,
});
export type OnePasswordField = typeof OnePasswordField.Type;
const OnePasswordId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{1,64}$/u));
export const OnePasswordItemTarget = Schema.Struct({
  connection: OnePasswordConnection,
  vault: OnePasswordId,
  item: OnePasswordId,
});
export const NewServiceAccount = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  token: Schema.RedactedFromValue(
    Schema.String.check(Schema.isPattern(/^ops_[A-Za-z0-9_+/=-]{1,8192}$/u)),
  ),
});
export type NewServiceAccount = typeof NewServiceAccount.Type;
