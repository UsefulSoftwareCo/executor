import { signInCallback } from "@executor-js/hosted-web/contracts/navigation";
import { settles } from "@executor-js/ui/hooks/settle";
import { BrowserAtoms } from "@executor-js/hosted-web/contracts/telemetry";
import { AuthFailed, authRequest, sessionAtom } from "@executor-js/hosted-web/contracts/auth";
import { passkeyClient } from "@better-auth/passkey/client";
import { createAuthClient } from "better-auth/client";
import { twoFactorClient } from "better-auth/client/plugins";
import { browserOnly, dashboardAuthClientOptions } from "@executor-js/ui/contracts/http";
import { Effect, Option, Schema } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { SignInSettings } from "./document.ts";
import { invalidate } from "@executor-js/ui/contracts/mutations";

const authClient = createAuthClient({
  ...dashboardAuthClientOptions,
  plugins: [twoFactorClient(), passkeyClient()],
});

const liveConfiguration = browserOnly(
  settles(
    BrowserAtoms.atom(
      authRequest((options) => authClient.$fetch<unknown>("/self-host/config", options)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(SignInSettings)),
        Effect.catchTag("SchemaError", () =>
          Effect.fail(
            new AuthFailed({ message: "Unable to load sign-in settings. Reload to try again." }),
          ),
        ),
      ),
    ),
  ),
);

const entryConfiguration = Atom.make<Option.Option<SignInSettings>>(Option.none()).pipe(
  Atom.serializable({ key: "self-host:sign-in-settings", schema: Schema.Option(SignInSettings) }),
  Atom.keepAlive,
);

export const configurationAtom = Atom.readable(
  (get) => {
    const entry = get(entryConfiguration);
    return Option.isSome(entry)
      ? AsyncResult.success<SignInSettings, AuthFailed>(entry.value)
      : get(liveConfiguration);
  },
  (refresh) => {
    refresh(entryConfiguration);
    refresh(liveConfiguration);
  },
);

export const signInInitialValues = (settings: SignInSettings | null) =>
  settings === null ? [] : [Atom.initialValue(entryConfiguration, Option.some(settings))];

export type SelfHostSignIn =
  | { readonly kind: "login"; readonly email: string; readonly password: string }
  | {
      readonly kind: "setup";
      readonly name: string;
      readonly email: string;
      readonly password: string;
      readonly organizationName: string;
    }
  | {
      readonly kind: "invite";
      readonly name: string;
      readonly email: string;
      readonly password: string;
      readonly invitation: string;
    }
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "backup-code"; readonly code: string }
  | { readonly kind: "passkey" }
  | { readonly kind: "sso"; readonly redirect: string };

const needsCode = Schema.is(Schema.Struct({ twoFactorRedirect: Schema.Literal(true) }));
const needsSignIn = Schema.is(Schema.Struct({ signIn: Schema.Literal(true) }));
const passwordSignIn = (input: { readonly email: string; readonly password: string }) =>
  authRequest<unknown>((options) =>
    authClient.signIn.email({ email: input.email, password: input.password }, options),
  );

export const selfHostSignInAtom = BrowserAtoms.fn((input: SelfHostSignIn, get) => {
  const action =
    input.kind === "login"
      ? passwordSignIn(input)
      : input.kind === "code"
        ? authRequest<unknown>((options) =>
            authClient.twoFactor.verifyTotp({ code: input.code }, options),
          )
        : input.kind === "backup-code"
          ? authRequest<unknown>((options) =>
              authClient.twoFactor.verifyBackupCode({ code: input.code }, options),
            )
          : input.kind === "passkey"
            ? authRequest<unknown>((options) => authClient.signIn.passkey({}, options))
            : input.kind === "sso"
              ? authRequest<unknown>((options) =>
                  authClient.signIn.social(
                    {
                      provider: "sso",
                      callbackURL: signInCallback(input.redirect),
                      errorCallbackURL: `/login?redirect=${encodeURIComponent(input.redirect)}`,
                    },
                    options,
                  ),
                )
              : authRequest<unknown>((options) =>
                  authClient.$fetch(
                    input.kind === "setup" ? "/self-host/setup" : "/self-host/register",
                    {
                      ...options,
                      method: "POST",
                      body: input,
                    },
                  ),
                ).pipe(
                  Effect.flatMap((joined) =>
                    needsSignIn(joined) ? passwordSignIn(input) : Effect.succeed(joined),
                  ),
                );
  return action.pipe(
    Effect.withSpan(`ui.auth.${input.kind}`),
    Effect.tap(() =>
      Effect.sync(() => {
        invalidate(get, sessionAtom);
        get.refresh(configurationAtom);
      }),
    ),
    Effect.map((answer) => (needsCode(answer) ? ("code" as const) : ("done" as const))),
  );
});

const LinkedAccounts = Schema.Array(Schema.Struct({ providerId: Schema.String }));

export const ssoConnectedAtom = browserOnly(
  settles(
    BrowserAtoms.atom(
      authRequest((options) => authClient.listAccounts({}, options)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(LinkedAccounts)),
        Effect.map((accounts) => accounts.some((account) => account.providerId === "sso")),
        Effect.catchTag("SchemaError", () =>
          Effect.fail(new AuthFailed({ message: "Unable to read your sign-in methods." })),
        ),
        Effect.withSpan("ui.auth.sso_connected"),
      ),
    ),
  ),
);

export const connectSsoAtom = BrowserAtoms.fn(() =>
  authRequest((options) =>
    authClient.linkSocial(
      {
        provider: "sso",
        callbackURL: "/account/security",
        errorCallbackURL: "/account/security",
      },
      options,
    ),
  ).pipe(Effect.withSpan("ui.auth.connect_sso"), Effect.asVoid),
);
