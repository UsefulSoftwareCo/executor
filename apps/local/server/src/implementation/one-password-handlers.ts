import type { CredentialReferences } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { ServerConfig } from "../contracts/config.ts";
import { DashboardApi } from "../contracts/dashboard.ts";
import { onePasswordSource } from "../contracts/one-password.ts";
import type { LocalAuth } from "./auth.ts";
import { browserOnly, pairedByPerson, personOnly } from "./browser-only.ts";
import type { OnePassword } from "./one-password.ts";

export const personPicked = (onePassword: OnePassword, references: CredentialReferences) =>
  Effect.forEach(
    Object.values(references).filter(({ source }) => source === onePasswordSource),
    ({ connection }) => onePassword.personIsHere(connection),
    { discard: true },
  );

export const onePasswordHandlers = (
  onePassword: OnePassword,
  config: ServerConfig,
  auth: LocalAuth,
) => {
  const person = personOnly(config, auth);
  return HttpApiBuilder.group(DashboardApi, "onePassword", (handlers) =>
    handlers
      .handle("status", () =>
        browserOnly(config, auth).pipe(
          Effect.andThen(Effect.all([onePassword.available, pairedByPerson(config, auth)])),
          Effect.map(([available, usable]) => ({ available, usable })),
        ),
      )
      .handle("logins", () => person.pipe(Effect.andThen(onePassword.logins)))
      .handle("items", ({ payload }) =>
        person.pipe(Effect.andThen(onePassword.items(payload.connection))),
      )
      .handle("fields", ({ payload }) => person.pipe(Effect.andThen(onePassword.fields(payload))))
      .handle("addService", ({ payload }) =>
        person.pipe(Effect.andThen(onePassword.addService(payload))),
      )
      .handle("removeService", ({ payload }) =>
        person.pipe(
          Effect.andThen(onePassword.removeService(payload.connection)),
          Effect.as({ connection: payload.connection }),
        ),
      ),
  );
};
