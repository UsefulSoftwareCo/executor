import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { Actors } from "./actors.ts";
import { Api, body, type Session } from "./api.ts";
import { Evidence } from "./evidence.ts";
import { McpClient } from "./mcp-client.ts";
import { Target } from "./platform.ts";

export const executorExecutionCeilingMs = 5 * 60_000;

export const Deployed = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
});
export const Token = Schema.Struct({
  key: Schema.RedactedFromValue(Schema.String),
  id: Schema.String,
});
export const Access = Schema.Struct({ revision: Schema.String });
export const SignedIn = Schema.Struct({
  user: Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String }),
});
export const Groups = Schema.Struct({
  members: Schema.Array(Schema.Struct({ id: Schema.String, userId: Schema.String })),
});
export const Group = Schema.Struct({ id: Schema.String });
export const Viewer = Schema.Struct({ userId: Schema.String });
export const MemberList = Schema.Struct({
  members: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      role: Schema.String,
      user: Schema.Struct({ email: Schema.String }),
    }),
  ),
});
export const Started = Schema.Struct({ connection: Schema.String, url: Schema.String });
export const AccountRow = Schema.Struct({ id: Schema.String });

export const asPlainMember = (actor: Session) =>
  Effect.gen(function* () {
    const api = yield* Api,
      actors = yield* Actors;
    const { email } = yield* Effect.flatMap(
      api.request(actor, "GET", "/api/auth/get-session"),
      (response) => body(SignedIn, response),
    ).pipe(Effect.map((signedIn) => signedIn.user));
    const listed = yield* body(
      MemberList,
      yield* api.request(
        actors.owner,
        "GET",
        `/api/auth/organization/list-members?organizationId=${actors.organization.id}`,
      ),
    );
    const membership = listed.members.find((item) => item.user.email === email);
    if (membership === undefined) return yield* Effect.die(new Error(`${email} is not a member`));
    const setRole = (to: string) =>
      api
        .request(actors.owner, "POST", "/api/auth/organization/update-member-role", {
          organizationId: actors.organization.id,
          memberId: membership.id,
          role: to,
        })
        .pipe(Effect.tap((response) => Effect.sync(() => expect(response.status).toBe(200))));
    yield* Effect.addFinalizer(() => setRole(membership.role).pipe(Effect.orDie));
    yield* setRole("member");
  });

export const selfHostAppsHostSetup = Effect.gen(function* () {
  const api = yield* Api,
    actors = yield* Actors,
    mcp = yield* McpClient,
    evidence = yield* Evidence;
  const organization = actors.organization.id,
    prefix = `/api/organizations/${organization}`;
  const cleanups: Array<Effect.Effect<unknown, unknown>> = [];
  yield* Effect.addFinalizer(() =>
    Effect.forEach(cleanups.reverse(), (cleanup) => Effect.ignore(cleanup), { discard: true }),
  );
  const deploy = (actor: Session, name: string, files: ReadonlyArray<unknown>) =>
    Effect.gen(function* () {
      const deployed = yield* api.request(actor, "POST", `${prefix}/apps/deploy`, { name, files });
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
      const app = yield* body(Deployed, deployed);
      cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`));
      return app;
    });
  const redeploy = (actor: Session, app: string, files: ReadonlyArray<unknown>) =>
    Effect.gen(function* () {
      const deployed = yield* api.request(actor, "POST", `${prefix}/apps/${app}/deploy`, {
        files,
      });
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    });
  const userOf = (actor: Session) =>
    Effect.flatMap(api.request(actor, "GET", "/api/auth/get-session"), (response) =>
      body(SignedIn, response),
    ).pipe(Effect.map((signedIn) => signedIn.user));
  const keyFor = (actor: Session, label: string) =>
    Effect.gen(function* () {
      const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
        name: `Self-host app host ${label}`,
      });
      expect(issued.status, JSON.stringify(issued.body)).toBe(200);
      const key = yield* body(Token, issued);
      cleanups.push(api.request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id }));
      return key;
    });
  const agent = (
    actor: Session,
    label: string,
    organizationId = organization,
    reuse?: typeof Token.Type,
  ) =>
    Effect.gen(function* () {
      const key = reuse ?? (yield* keyFor(actor, label));
      const client = yield* mcp.connect(key.key, `self-host-apps-host-${label}`, {
        organization: organizationId,
        mode: "model",
      });
      const send = (step: string, name: string, args: unknown) =>
        client.use(`${label}: ${step}`, (client, signal) =>
          client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
            signal,
            timeout: executorExecutionCeilingMs,
          }),
        );
      const approved = (step: string, name: string, args: unknown) =>
        Effect.gen(function* () {
          let result = yield* send(step, name, args);
          for (let round = 1; round <= 5; round++) {
            const pending = Schema.decodeUnknownOption(
              Schema.Struct({
                status: Schema.Literal("approval-required"),
                requestId: Schema.String,
              }),
            )(result.structuredContent);
            if (pending._tag === "None") return result;
            result = yield* send(`${step}: approve`, "resume", {
              requestId: pending.value.requestId,
              response: { action: "accept", content: {} },
            });
          }
          return result;
        });
      const raw = (step: string, name: string, args: unknown) =>
        approved(step, name, args).pipe(
          Effect.tap((result) =>
            evidence.json(
              `${label}-${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent ?? result.content,
            ),
          ),
        );
      const tool = <A>(step: string, name: string, args: unknown, schema: Schema.Codec<A>) =>
        raw(step, name, args).pipe(
          Effect.flatMap((result) => Schema.decodeUnknownEffect(schema)(result.structuredContent)),
        );
      const disconnect = client.use(`${label}: disconnect`, (client) => client.close());
      return { raw, tool, key, disconnect };
    });
  const setAudience = (app: string, audience: unknown) =>
    Effect.gen(function* () {
      const path = `${prefix}/apps/${app}/access`;
      const access = yield* body(Access, yield* api.request(actors.owner, "GET", path));
      const changed = yield* api.request(actors.owner, "PATCH", path, {
        revision: access.revision,
        audience,
      });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    });
  const groupOf = (actor: Session, name: string) =>
    Effect.gen(function* () {
      const listed = yield* body(
        Groups,
        yield* api.request(actors.owner, "GET", `${prefix}/groups`),
      );
      const viewer = yield* body(Viewer, yield* api.request(actor, "GET", "/api/viewer"));
      const member = listed.members.find((item) => item.userId === viewer.userId);
      if (member === undefined) return yield* Effect.die(new Error("The actor is not a member"));
      const created = yield* api.request(actors.owner, "POST", `${prefix}/groups`, {
        name,
        description: "",
        memberIds: [member.id],
      });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      return (yield* body(Group, created)).id;
    });
  const startConnection = (actor: Session, app: string, name: string) =>
    Effect.gen(function* () {
      const response = yield* api.request(
        actor,
        "POST",
        `/dashboard/api/apps-host/apps/${app}/accounts/${name}/connections`,
      );
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return yield* body(Started, response);
    });
  const submitKey = (actor: Session, connection: string, value: string, method = "key") =>
    api.request(actor, "POST", `${prefix}/connections/${connection}/submit`, {
      method,
      label: value,
      fields: { api_key: value },
    });
  const linkKey = (actor: Session, app: string, name: string, value: string) =>
    Effect.gen(function* () {
      const { connection } = yield* startConnection(actor, app, name);
      const response = yield* submitKey(actor, connection, value);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return (yield* body(AccountRow, response)).id;
    });
  const setSetting = (actor: Session, app: string, name: string, value: string) =>
    Effect.gen(function* () {
      const response = yield* api.request(
        actor,
        "PUT",
        `/dashboard/api/apps-host/apps/${app}/settings/${name}`,
        { value },
      );
      expect(response.status, JSON.stringify(response.body)).toBe(200);
    });
  const appHost = (app: { readonly slug: string }) =>
    Effect.map(
      Target,
      (target) =>
        `${app.slug}.${actors.organization.slug}.localhost:${new URL(target.metadata.origin).port}`,
    );
  return {
    api,
    actors,
    organization,
    prefix,
    deploy,
    redeploy,
    startConnection,
    submitKey,
    linkKey,
    setSetting,
    appHost,
    userOf,
    agent,
    setAudience,
    groupOf,
    cleanups,
  };
});

export const appAddress = (
  origin: string,
  host: string,
  path: string,
  headers: Record<string, string> = {},
  send?: { readonly method: string; readonly body: string },
) =>
  Effect.callback<
    {
      readonly status: number;
      readonly headers: Readonly<Record<string, string | string[] | undefined>>;
      readonly text: string;
    },
    Error
  >((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: send?.method ?? "GET",
        headers: { ...headers, host },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end(send?.body);
  });
