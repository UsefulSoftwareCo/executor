import { Schema } from "effect";

export const DialogShown = Schema.Struct({
  kind: Schema.Literals(["message", "error"]),
  parent: Schema.NullOr(Schema.String),
  type: Schema.String,
  title: Schema.String,
  message: Schema.String,
  detail: Schema.String,
  buttons: Schema.Array(Schema.String),
  defaultId: Schema.NullOr(Schema.Number),
  cancelId: Schema.NullOr(Schema.Number),
  checkboxLabel: Schema.NullOr(Schema.String),
});
export type DialogShown = typeof DialogShown.Type;

export const DialogAnswer = Schema.Struct({
  response: Schema.Number,
  checkboxChecked: Schema.Boolean,
});
export type DialogAnswer = typeof DialogAnswer.Type;
