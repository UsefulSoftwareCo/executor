import * as Cloudflare from "alchemy/Cloudflare";
import { Config, Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { scoreboardAccess } from "../contracts/scoreboard-store.ts";

export class SignInUnknown extends Schema.TaggedError<SignInUnknown>()("SignInUnknown", {
  message: Schema.String,
}) {}

const ownerRole = "Super Administrator - All Privileges";

const Members = Schema.Struct({
  result: Schema.Array(
    Schema.Struct({
      status: Schema.String,
      user: Schema.Struct({ email: Schema.String }),
      roles: Schema.Array(Schema.Struct({ name: Schema.String })),
    }),
  ),
});

const Organization = Schema.Struct({
  result: Schema.Struct({ auth_domain: Schema.String }),
});

const accountRead = <S extends Schema.Top>(
  schema: S,
  account: string,
  token: Redacted.Redacted<string>,
  path: string,
) =>
  HttpClient.HttpClient.pipe(
    Effect.flatMap((client) =>
      client.execute(
        HttpClientRequest.get(
          `https://api.cloudflare.com/client/v4/accounts/${account}${path}`,
        ).pipe(HttpClientRequest.bearerToken(Redacted.value(token))),
      ),
    ),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(
      (error) =>
        new SignInUnknown({ message: `Could not read ${path} from the account: ${String(error)}` }),
    ),
    Effect.provide(FetchHttpClient.layer),
  );

export const accountSignIn = Effect.gen(function* () {
  const account = yield* Config.NonEmptyString("CLOUDFLARE_ACCOUNT_ID");
  const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN");
  const members = yield* accountRead(Members, account, token, "/members");
  const owners = members.result.filter(
    (member) =>
      member.status === "accepted" && member.roles.some((role) => role.name === ownerRole),
  );
  if (owners.length !== 1)
    return yield* new SignInUnknown({
      message: `The account has ${owners.length} accepted members with the role "${ownerRole}"; the scoreboard admits exactly one owner, so it cannot tell whom to admit`,
    });
  const organization = yield* accountRead(Organization, account, token, "/access/organizations");
  return {
    owner: owners[0]!.user.email,
    teamDomain: `https://${organization.result.auth_domain}`,
  };
});

export const ScoreboardSignIn = Effect.gen(function* () {
  const signIn = yield* accountSignIn.pipe(
    Effect.catchTag("SignInUnknown", (error) => Effect.die(error.message)),
  );
  const application = yield* Cloudflare.Access.Application("ScoreboardSignIn", {
    type: "self_hosted",
    name: scoreboardAccess.applicationName,
    domain: scoreboardAccess.applicationDomain,
    sessionDuration: "24h",
    appLauncherVisible: false,
    policies: [
      {
        name: "Allow the owner",
        decision: "allow",
        include: [{ email: signIn.owner }],
      },
    ],
  });
  return { signIn, application };
});
