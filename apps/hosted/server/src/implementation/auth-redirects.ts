import type { GenericEndpointContext } from "better-auth";
import { APIError } from "better-auth/api";
import { redirectTarget } from "@executor-js/utils/redirect-target";

const redirectFields = [
  "callbackURL",
  "errorCallbackURL",
  "newUserCallbackURL",
  "redirectTo",
] as const;

const fieldsOf = (input: unknown): Readonly<Record<string, unknown>> =>
  typeof input === "object" && input !== null ? (input as Readonly<Record<string, unknown>>) : {};

export const refuseUntrustedRedirects = (context: GenericEndpointContext): void => {
  const own = new URL(context.context.baseURL).origin;
  for (const input of [fieldsOf(context.query), fieldsOf(context.body)])
    for (const field of redirectFields) {
      const value = input[field];
      if (value === undefined || value === null || value === "") continue;
      const target = redirectTarget(value, own);
      if (
        target === null ||
        (target.origin !== own && !context.context.isTrustedOrigin(target.origin))
      )
        throw new APIError("FORBIDDEN", { message: `Invalid ${field}` });
    }
};
