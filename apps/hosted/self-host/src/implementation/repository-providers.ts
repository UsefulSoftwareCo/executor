import { SelfHostSettingInvalid } from "../contracts/config.ts";
import { Config, Effect, Redacted, Schema } from "effect";
import { SourceError } from "@executor-js/sdk/core";
import type { Network, Remote } from "./repository-transport.ts";

const segment = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/u));
const number = Schema.Int.check(Schema.isGreaterThan(0));
const profile = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("github"),
    appId: number,
    installation: number,
    organization: segment,
    account: number,
  }),
  Schema.Struct({
    kind: Schema.Literal("artifacts"),
    account: Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u)),
    namespace: segment,
  }),
]);
export type Profile = typeof profile.Type;
export const Settings = Schema.Struct({
  profiles: Schema.Record(Schema.String, profile),
  defaults: Schema.Record(Schema.String, segment),
  moves: Schema.Array(
    Schema.Struct({
      owner: Schema.NonEmptyString,
      code: Schema.String.check(Schema.isPattern(/^code_[a-zA-Z0-9_-]+$/u)),
      from: segment,
      to: segment,
      generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      head: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
      apply: Schema.Boolean,
      existing: Schema.optionalKey(Schema.Struct({ name: segment, id: Schema.NonEmptyString })),
    }),
  ),
});
export interface Connection {
  readonly profile: Profile;
  readonly secret: Redacted.Redacted<string>;
}
export const configuration = Effect.gen(function* () {
  const raw = yield* Config.String("EXECUTOR_REPOSITORY_PROVIDERS").pipe(
    Config.withDefault('{"profiles":{},"defaults":{},"moves":[]}'),
  );
  const settings = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Settings))(raw);
  const connections = new Map<string, Connection>();
  for (const [name, value] of Object.entries(settings.profiles)) {
    if (!/^[A-Z][A-Z0-9_]*$/u.test(name))
      return yield* Effect.fail(
        new SelfHostSettingInvalid({
          message: "Repository profile names must be uppercase environment suffixes",
        }),
      );
    const secret = yield* Config.Redacted("EXECUTOR_REPOSITORY_SECRET_" + name);
    connections.set(name, { profile: value, secret });
  }
  for (const name of Object.values(settings.defaults)) {
    if (name !== "local" && !connections.has(name))
      return yield* Effect.fail(
        new SelfHostSettingInvalid({ message: "Unknown default repository profile " + name }),
      );
  }
  return { settings, connections };
});

const invalid = () => new SourceError({ reason: "git" });
const encode = (s: string) => btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
const jwt = async (appId: number, secret: Redacted.Redacted<string>) => {
  const now = Math.floor(Date.now() / 1000);
  const header = encode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = encode(JSON.stringify({ iss: appId, iat: now - 60, exp: now + 480 }));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(Redacted.value(secret)), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(header + "." + body),
  );
  return header + "." + body + "." + encode(String.fromCharCode(...new Uint8Array(signature)));
};
const githubRepo = Schema.Struct({
  id: number,
  private: Schema.Literal(true),
  owner: Schema.Struct({ id: number }),
  name: Schema.String,
  archived: Schema.Literal(false),
  disabled: Schema.Literal(false),
});
const artifactRepo = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Struct({ id: Schema.NonEmptyString, remote: Schema.String }),
});
export interface Destination {
  readonly name: string;
  readonly id: string;
}
export const connect = (
  connection: Connection,
  network: Network,
  name: string,
  existing?: Destination,
) =>
  Effect.tryPromise({
    try: async (): Promise<{ destination: Destination; remote: Remote }> => {
      const { profile, secret } = connection;
      if (!/^[a-zA-Z0-9_-]+$/u.test(name) || (existing && existing.name !== name)) throw invalid();
      const api = async (url: string, token: string, body?: object): Promise<unknown> => {
        const response = await network(
          new Request(url, {
            headers: {
              authorization: "Bearer " + token,
              "user-agent": "executor-self-host",
              "content-type": "application/json",
            },
            redirect: "manual",
            signal: AbortSignal.timeout(30000),
            ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
          }),
        );
        if (!response.ok) throw invalid();
        return response.json();
      };
      if (profile.kind === "github") {
        const base = "https://api.github.com";
        const signed = await jwt(profile.appId, secret);
        const installation = base + "/app/installations/" + profile.installation;
        const issue = async (body: object) =>
          Schema.decodeUnknownSync(Schema.Struct({ token: Schema.NonEmptyString }))(
            await api(installation + "/access_tokens", signed, body),
          ).token;
        const provision = async () => {
          const info = Schema.decodeUnknownSync(
            Schema.Struct({ account: Schema.Struct({ id: number, login: Schema.String }) }),
          )(await api(installation, signed));
          if (info.account.id !== profile.account || info.account.login !== profile.organization)
            throw invalid();
          const token = await issue({ permissions: { administration: "write" } });
          return Schema.decodeUnknownSync(githubRepo)(
            await api(base + "/orgs/" + profile.organization + "/repos", token, {
              name,
              private: true,
              auto_init: false,
            }),
          );
        };
        const target = existing ?? (await provision());
        const id = Number(target.id);
        if (!Number.isSafeInteger(id) || id < 1) throw invalid();
        const token = await issue({ repository_ids: [id], permissions: { contents: "write" } });
        const repo = Schema.decodeUnknownSync(githubRepo)(
          await api(base + "/repos/" + profile.organization + "/" + name, token),
        );
        if (repo.id !== id || repo.owner.id !== profile.account || repo.name !== name)
          throw invalid();
        return {
          destination: { id: String(id), name },
          remote: {
            url: "https://github.com/" + profile.organization + "/" + name + ".git",
            authorization: Redacted.make("Basic " + btoa("x-access-token:" + token)),
          },
        };
      }
      const base =
        "https://api.cloudflare.com/client/v4/accounts/" +
        profile.account +
        "/artifacts/namespaces/" +
        profile.namespace;
      const bearer = Redacted.value(secret);
      const repo = Schema.decodeUnknownSync(artifactRepo)(
        existing
          ? await api(base + "/repos/" + name, bearer)
          : await api(base + "/repos", bearer, { name }),
      ).result;
      const url =
        "https://" +
        profile.account +
        ".artifacts.cloudflare.net/git/" +
        profile.namespace +
        "/" +
        name +
        ".git";
      if (repo.remote !== url || (existing && existing.id !== repo.id)) throw invalid();
      const token = Schema.decodeUnknownSync(
        Schema.Struct({
          success: Schema.Literal(true),
          result: Schema.Struct({ plaintext: Schema.NonEmptyString }),
        }),
      )(await api(base + "/tokens", bearer, { repo: name, scope: "write", ttl: 3600 }));
      return {
        destination: { id: repo.id, name },
        remote: { url, authorization: Redacted.make("Bearer " + token.result.plaintext) },
      };
    },
    catch: invalid,
  });
