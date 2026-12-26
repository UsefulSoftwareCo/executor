import { AuthFailed, authRequest } from "@executor-js/hosted-web/contracts/auth";
import { sessionsAtom } from "@executor-js/hosted-web/contracts/account";
import { observeBrowserUsage } from "@executor-js/hosted-web/contracts/product-analytics";
import { BrowserAtoms } from "@executor-js/hosted-web/contracts/telemetry";
import { browserOnly, dashboardAuthClientOptions } from "@executor-js/ui/contracts/http";
import { acknowledge, acknowledgedQuery, invalidate } from "@executor-js/ui/contracts/mutations";
import { settles } from "@executor-js/ui/hooks/settle";
import { createAuthClient } from "better-auth/client";
import { twoFactorClient } from "better-auth/client/plugins";
import { Effect, Schema } from "effect";

const authClient = createAuthClient({
  ...dashboardAuthClientOptions,
  plugins: [twoFactorClient()],
});

const Session = Schema.Struct({
  user: Schema.Struct({ twoFactorEnabled: Schema.optional(Schema.NullOr(Schema.Boolean)) }),
});
const Accounts = Schema.Array(Schema.Struct({ providerId: Schema.String }));

const twoFactorQuery = browserOnly(
  settles(
    BrowserAtoms.atom(
      Effect.all(
        [
          authRequest<unknown>((options) => authClient.getSession({}, options)).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Session)),
          ),
          authRequest<unknown>((options) => authClient.listAccounts({}, options)).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Accounts)),
          ),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map(([session, accounts]) => ({
          enabled: session.user.twoFactorEnabled === true,
          password: accounts.some((account) => account.providerId === "credential"),
        })),
        Effect.catchTag("SchemaError", () =>
          Effect.fail(new AuthFailed({ message: "Unable to read your sign-in methods." })),
        ),
        Effect.withSpan("ui.auth.two_factor"),
      ),
    ),
  ),
);
export const twoFactorAtom = acknowledgedQuery(twoFactorQuery);

const Setup = Schema.Struct({
  totpURI: Schema.NonEmptyString,
  backupCodes: Schema.Array(Schema.NonEmptyString),
});
export type TwoFactorSetup = typeof Setup.Type;
const BackupCodes = Schema.Struct({ backupCodes: Schema.Array(Schema.NonEmptyString) });
const unreadable = () =>
  Effect.fail(new AuthFailed({ message: "Something went wrong. Reload and try again." }));

export const startTwoFactorAtom = BrowserAtoms.fn((password: string) =>
  authRequest<unknown>((options) => authClient.twoFactor.enable({ password }, options)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Setup)),
    Effect.catchTag("SchemaError", unreadable),
    Effect.withSpan("ui.auth.startTwoFactor"),
  ),
);

export const confirmTwoFactorAtom = BrowserAtoms.fn((code: string, get) =>
  authRequest<unknown>((options) => authClient.twoFactor.verifyTotp({ code }, options)).pipe(
    (work) => observeBrowserUsage("auth", "enable_two_factor", work),
    Effect.tap(() =>
      Effect.sync(() => {
        acknowledge(get, twoFactorAtom, (current) => ({ ...current, enabled: true }));
        invalidate(get, sessionsAtom);
      }),
    ),
    Effect.withSpan("ui.auth.confirmTwoFactor"),
    Effect.asVoid,
  ),
);

export const disableTwoFactorAtom = BrowserAtoms.fn((password: string, get) =>
  authRequest<unknown>((options) => authClient.twoFactor.disable({ password }, options)).pipe(
    (work) => observeBrowserUsage("auth", "disable_two_factor", work),
    Effect.tap(() =>
      Effect.sync(() => {
        acknowledge(get, twoFactorAtom, (current) => ({ ...current, enabled: false }));
        invalidate(get, sessionsAtom);
      }),
    ),
    Effect.withSpan("ui.auth.disableTwoFactor"),
    Effect.asVoid,
  ),
);

export const renewBackupCodesAtom = BrowserAtoms.fn((password: string) =>
  authRequest<unknown>((options) =>
    authClient.twoFactor.generateBackupCodes({ password }, options),
  ).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(BackupCodes)),
    Effect.map(({ backupCodes }) => backupCodes),
    Effect.catchTag("SchemaError", unreadable),
    Effect.withSpan("ui.auth.renewBackupCodes"),
  ),
);
