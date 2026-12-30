import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { freshConnectionHttpClient } from "./fresh-connections.ts";
import { inject } from "vitest";
import type { Host } from "../contracts/host.ts";
import {
  type ClientAddress,
  clientAddressHeaders,
  type HostedInvitee,
  type HostedSession,
  HostedSignInFailed,
  hostedHost,
  inviteToOrganization,
  newClientAddress,
  registerSelfHostInvitee,
  signInCloudByEmail,
  signInCloudInvitee,
  signInSelfHost,
} from "./hosted.ts";
import { startSelfHost } from "./self-host.ts";

export const HostedTarget = Schema.Union([
  Schema.Struct({
    product: Schema.Literal("cloud"),
    url: Schema.String,
    control: Schema.String,
  }),
  Schema.Struct({
    product: Schema.Literal("self-host"),
    image: Schema.String,
    registry: Schema.String,
  }),
]);
export type HostedTarget = typeof HostedTarget.Type;

declare module "vitest" {
  export interface ProvidedContext {
    labHosted: HostedTarget;
  }
}

const Delivered = Schema.Struct({
  to: Schema.Array(Schema.String),
  subject: Schema.String,
  text: Schema.optional(Schema.NullOr(Schema.String)),
  html: Schema.optional(Schema.NullOr(Schema.String)),
});

const unique = () => randomBytes(8).toString("hex");

export const hostedProduct = () =>
  Schema.decodeUnknownSync(HostedTarget)(inject("labHosted")).product;

const memberOf = (options: {
  readonly product: "cloud" | "self-host";
  readonly baseUrl: string;
  readonly session: HostedSession;
  readonly join: (
    invitation: string,
    email: string,
  ) => Effect.Effect<HostedInvitee, HostedSignInFailed>;
}): Effect.Effect<Pick<Host, "api" | "http">, HostedSignInFailed> =>
  Effect.gen(function* () {
    const email = `lab-member-${unique()}@example.com`;
    const invitation = yield* inviteToOrganization({
      baseUrl: options.baseUrl,
      session: options.session,
      email,
      role: "member",
    });
    const joined = yield* options.join(invitation.id, email);
    const member = hostedHost({
      product: options.product,
      baseUrl: options.baseUrl,
      session: {
        ...options.session,
        email,
        cookies: joined.cookies,
        setCookies: joined.setCookies,
      },
    });
    return { api: member.api, http: member.http };
  });

const makeHostedTestHost = Effect.fnUntraced(function* (options: { readonly buildsApps: boolean }) {
  const target = Schema.decodeUnknownSync(HostedTarget)(inject("labHosted"));
  const name = unique();
  if (target.product === "cloud") {
    const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
    const session = yield* signInCloudByEmail({
      baseUrl: target.url,
      from: newClientAddress("cloud"),
      email: `lab-${name}@example.com`,
      team: `Lab ${name}`,
      sentBefore: 0,
      nextMail: (address, after) =>
        http
          .execute(
            HttpClientRequest.get(`${target.control}/mail/next`).pipe(
              HttpClientRequest.setUrlParams({ to: address, after: String(after) }),
            ),
          )
          .pipe(
            Effect.flatMap((response) => response.text),
            Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Delivered))),
          ),
    });
    return {
      ...hostedHost({ product: "cloud", baseUrl: target.url, session }),
      member: memberOf({
        product: "cloud",
        baseUrl: target.url,
        session,
        join: (invitation, email) =>
          signInCloudInvitee({
            baseUrl: target.url,
            from: newClientAddress("cloud"),
            email,
            invitation,
            accept: true,
            sentBefore: 1,
            nextMail: (address, after) =>
              http
                .execute(
                  HttpClientRequest.get(`${target.control}/mail/next`).pipe(
                    HttpClientRequest.setUrlParams({ to: address, after: String(after) }),
                  ),
                )
                .pipe(
                  Effect.flatMap((response) => response.text),
                  Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Delivered))),
                ),
          }),
      }),
    };
  }
  const instance = yield* startSelfHost({
    image: target.image,
    trustLabAsProxy: true,
    logFile: join(tmpdir(), `executor-lab-self-host-${name}.log`),
    ...(options.buildsApps
      ? {
          npmRegistry: {
            packed: target.registry,
            evidence: join(tmpdir(), `executor-lab-npm-registry-${name}`),
          },
        }
      : {}),
  }).pipe(Effect.provide(NodeServices.layer));
  const session = yield* signInSelfHost({
    baseUrl: instance.url,
    from: newClientAddress("self-host"),
    email: `lab-${name}@example.com`,
    password: Redacted.make(unique()),
    organization: "Lab",
  });
  return {
    ...hostedHost({ product: "self-host", baseUrl: instance.url, session }),
    member: memberOf({
      product: "self-host",
      baseUrl: instance.url,
      session,
      join: (invitation, email) =>
        registerSelfHostInvitee({
          baseUrl: instance.url,
          name: "Lab member",
          email,
          password: Redacted.make(unique()),
          invitation,
        }),
    }),
  };
});

export const hostedTestHost = makeHostedTestHost({ buildsApps: false });

export const hostedAppTestHost = makeHostedTestHost({ buildsApps: true });

export interface HostedSignIns {
  readonly product: "cloud" | "self-host";
  readonly signIn: (from: ClientAddress) => Effect.Effect<void, HostedSignInFailed>;
  readonly status: (
    from: ClientAddress,
    path: `/api/auth/${string}`,
    body: unknown,
  ) => Effect.Effect<number, HostedSignInFailed>;
}

const statusFrom =
  (baseUrl: string) => (from: ClientAddress, path: `/api/auth/${string}`, body: unknown) =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
      const response = yield* http
        .execute(
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(`${baseUrl}${path}`), body).pipe(
            HttpClientRequest.setHeaders({ origin: baseUrl, ...clientAddressHeaders(from) }),
          ),
        )
        .pipe(
          Effect.catchTag("HttpClientError", (error) =>
            Effect.fail(new HostedSignInFailed({ step: path, status: 0, body: error.message })),
          ),
        );
      return response.status;
    });

export const hostedSignIns = Effect.gen(function* () {
  const target = Schema.decodeUnknownSync(HostedTarget)(inject("labHosted"));
  if (target.product === "cloud") {
    const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
    return {
      product: "cloud",
      signIn: (from) => {
        const name = unique();
        return signInCloudByEmail({
          baseUrl: target.url,
          from,
          email: `lab-${name}@example.com`,
          team: `Lab ${name}`,
          sentBefore: 0,
          nextMail: (address, after) =>
            http
              .execute(
                HttpClientRequest.get(`${target.control}/mail/next`).pipe(
                  HttpClientRequest.setUrlParams({ to: address, after: String(after) }),
                ),
              )
              .pipe(
                Effect.flatMap((response) => response.text),
                Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Delivered))),
              ),
        }).pipe(Effect.asVoid);
      },
      status: statusFrom(target.url),
    } satisfies HostedSignIns;
  }
  const name = unique();
  const instance = yield* startSelfHost({
    image: target.image,
    trustLabAsProxy: true,
    logFile: join(tmpdir(), `executor-lab-self-host-${name}.log`),
  }).pipe(Effect.provide(NodeServices.layer));
  const email = `lab-${name}@example.com`;
  const password = Redacted.make(unique());
  yield* signInSelfHost({
    baseUrl: instance.url,
    from: newClientAddress("self-host"),
    email,
    password,
    organization: "Lab",
  });
  const status = statusFrom(instance.url);
  return {
    product: "self-host",
    signIn: (from) =>
      status(from, "/api/auth/sign-in/email", { email, password: Redacted.value(password) }).pipe(
        Effect.flatMap((answered) =>
          answered === 200
            ? Effect.void
            : Effect.fail(
                new HostedSignInFailed({
                  step: "sign in with password",
                  status: answered,
                  body: "",
                }),
              ),
        ),
      ),
    status,
  } satisfies HostedSignIns;
});
