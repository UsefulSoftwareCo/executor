import type { AuthContext } from "@better-auth/core";
import { Option, Schema } from "effect";

export type ImpersonationPolicy = "operators" | "off";

const Operator = Schema.Struct({
  role: Schema.NullOr(Schema.String),
  banned: Schema.optional(Schema.NullOr(Schema.Boolean)),
  banExpires: Schema.optional(Schema.NullOr(Schema.Date)),
});

export const isOperator = (user: unknown) =>
  Option.exists(
    Schema.decodeUnknownOption(Operator)(user),
    ({ role, banned, banExpires }) =>
      (role ?? "").split(",").some((name) => name.trim() === "admin") &&
      (banned !== true || (banExpires instanceof Date && banExpires.getTime() <= Date.now())),
  );

export const mayImpersonate = async (
  adapter: Pick<AuthContext["adapter"], "findOne">,
  policy: ImpersonationPolicy,
  impersonator: string,
) =>
  policy === "operators" &&
  isOperator(
    await adapter.findOne({
      model: "user",
      where: [{ field: "id", value: impersonator }],
      select: ["role", "banned", "banExpires"],
    }),
  );
