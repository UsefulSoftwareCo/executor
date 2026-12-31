import type { McpConnectionStore } from "@executor-js/hosted-server";
import { Effect, Schema } from "effect";

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const Issued = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_in: Schema.Number,
});
type Issued = typeof Issued.Type;

export type Send = (
  path: string,
  body?: unknown,
  extra?: Readonly<Record<string, string>>,
) => Effect.Effect<{
  readonly status: number;
  readonly answer: Readonly<Record<string, unknown>>;
}>;

export interface Audit {
  readonly action: string;
  readonly target: string | undefined;
  readonly by: string | undefined;
}

export interface SignInHost {
  readonly origin: string;
  readonly team: string;
  readonly owner: Send;
  readonly browser: () => Send;
  readonly query: <Row extends object>(
    statement: string,
    values?: ReadonlyArray<unknown>,
  ) => Effect.Effect<ReadonlyArray<Row>>;
  readonly join: (name: string) => Effect.Effect<Send>;
  readonly signInAgain: (email: string) => Effect.Effect<Send>;
  readonly reaches: (token: string) => Effect.Effect<string>;
  readonly removeAccount: (user: string) => Effect.Effect<void>;
  readonly revokeConnections: (user: string) => Effect.Effect<number>;
  readonly connections: McpConnectionStore;
  readonly audits?: ReadonlyArray<Audit>;
}

export const approvedClient = (host: SignInHost, name: string) =>
  Effect.gen(function* () {
    const email = `${name}@example.com`;
    const person = yield* host.join(name);
    const [user] = yield* host.query<{ id: string }>(`select id from "user" where email = $1`, [
      email,
    ]);
    const [signIn] = yield* host.query<{ id: string }>(
      `select id from session where "userId" = $1`,
      [user?.id],
    );
    const client = host.browser();
    const { answer: registered } = yield* client("/oauth2/register", {
      client_name: "Device",
      token_endpoint_auth_method: "none",
      grant_types: [deviceGrant, "refresh_token"],
      scope: "mcp offline_access",
    });
    const client_id = String(registered["client_id"]);
    const signInEndsIn = (seconds: number) =>
      host.query(
        `update session set "expiresAt" = date_trunc('second', now()) + $1 * interval '1 second' where id = $2`,
        [seconds, signIn?.id],
      );
    const cutShort = host.query(
      `update session set "expiresAt" = now() - interval '1 second', "updatedAt" = now() where id = $1`,
      [signIn?.id],
    );
    const timePasses = (seconds: number) =>
      Effect.forEach(
        [
          `update session set "expiresAt" = "expiresAt" - $1 * interval '1 second',
          "updatedAt" = "updatedAt" - $1 * interval '1 second'`,
          `update "oauthAccessToken" set "expiresAt" = "expiresAt" - $1 * interval '1 second',
          "createdAt" = "createdAt" - $1 * interval '1 second'`,
          `update "oauthRefreshToken" set "expiresAt" = "expiresAt" - $1 * interval '1 second',
          "createdAt" = "createdAt" - $1 * interval '1 second',
          "rotatedAt" = "rotatedAt" - $1 * interval '1 second',
          "rotationReplayExpiresAt" = "rotationReplayExpiresAt" - $1 * interval '1 second'`,
        ],
        (statement) => host.query(statement, [seconds]),
        { discard: true },
      );
    const token = (form: Readonly<Record<string, string>>) =>
      client("/oauth2/token", new URLSearchParams({ client_id, ...form }));
    const issued = (answer: unknown) =>
      Schema.decodeUnknownEffect(Issued)(answer).pipe(Effect.orDie);
    const approve = Effect.gen(function* () {
      yield* timePasses(5);
      const { answer: asked } = yield* client(
        "/oauth2/device-authorization",
        new URLSearchParams({
          client_id,
          scope: "mcp offline_access",
          resource: `${host.origin}/mcp`,
        }),
      );
      yield* person(
        "/device/decide",
        { accept: true, user_code: asked["user_code"] },
        { "x-executor-organization": host.team },
      );
      const { answer } = yield* token({
        grant_type: deviceGrant,
        device_code: String(asked["device_code"]),
      });
      return yield* issued(answer);
    });
    const renew = (from: Issued, more: Readonly<Record<string, string>> = {}) =>
      token({ grant_type: "refresh_token", refresh_token: from.refresh_token, ...more });
    const renewed = (from: Issued) =>
      renew(from).pipe(Effect.flatMap(({ answer }) => issued(answer)));
    const works = (access: Pick<Issued, "access_token">) =>
      host.reaches(access.access_token).pipe(Effect.map((answer) => answer === "works"));
    return {
      host,
      person,
      email,
      user: user?.id ?? "",
      signInEndsIn,
      cutShort,
      timePasses,
      approve,
      renew,
      renewed,
      works,
      signInAgain: host.signInAgain(email),
    };
  });

export type ApprovedClient = Effect.Success<ReturnType<typeof approvedClient>>;
