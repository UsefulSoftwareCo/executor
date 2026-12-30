import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/client";
import { Effect, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { dashboardAuthClientOptions } from "@executor-js/ui/contracts/http";
import { acknowledge, acknowledgedQuery, invalidate } from "@executor-js/ui/contracts/mutations";
import { revalidated } from "@executor-js/ui/contracts/refresh";
import { settles } from "@executor-js/ui/hooks/settle";
import { AccountFailed } from "./account.ts";
import { authRequest } from "./auth.ts";
import { observeBrowserUsage } from "./product-analytics.ts";
import { BrowserAtoms } from "./telemetry.ts";

const passkeyAuthClient = createAuthClient({
  ...dashboardAuthClientOptions,
  plugins: [passkeyClient()],
});

export const PasskeySummary = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  deviceType: Schema.String,
  backedUp: Schema.Boolean,
  createdAt: Schema.Date,
});
export type PasskeySummary = typeof PasskeySummary.Type;
const passkeysQuery = BrowserAtoms.atom(
  authRequest((options) => passkeyAuthClient.passkey.listUserPasskeys({}, options)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(PasskeySummary))),
    Effect.mapError(() => new AccountFailed({ message: "Unable to load your passkeys." })),
    Effect.withSpan("ui.auth.passkeys"),
  ),
).pipe(revalidated, settles);
export const passkeysAtom = acknowledgedQuery(passkeysQuery);
// external: better-auth sends addPasskey's `name` as the WebAuthn user name, which password managers
// save as the passkey's username and fill into Email. Without it the user name is the account email.
export const addPasskeyAtom = BrowserAtoms.fn((_: void, get) =>
  authRequest((options) => passkeyAuthClient.passkey.addPasskey({}, options)).pipe(
    (work) => observeBrowserUsage("auth", "add_passkey", work),
    Effect.tap(() => Effect.sync(() => invalidate(get, passkeysAtom))),
    Effect.withSpan("ui.auth.addPasskey"),
    Effect.asVoid,
  ),
);
export const deletePasskeyAtom = Atom.family((id: string) =>
  BrowserAtoms.fn((_: void, get) =>
    authRequest((options) => passkeyAuthClient.passkey.deletePasskey({ id }, options)).pipe(
      (work) => observeBrowserUsage("auth", "delete_passkey", work),
      Effect.tap(() =>
        Effect.sync(() =>
          acknowledge(get, passkeysAtom, (current) => current.filter((key) => key.id !== id)),
        ),
      ),
      Effect.withSpan("ui.auth.deletePasskey"),
      Effect.asVoid,
    ),
  ),
);
