import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Clock, Effect, Redacted, Schema } from "effect";
import { Cookies, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import type { ClockControl } from "../contracts/clock.ts";
import { McpCallFailed, MissingSeam, type ClientOptions, type Host } from "../contracts/host.ts";
import { freshConnectionFetch, freshConnectionHttpClient } from "./fresh-connections.ts";
import { makeNormaliser } from "./normalise.ts";
import { signInCode, type Mail } from "./stand-ins.ts";

export class HostedSignInFailed extends Schema.TaggedError<HostedSignInFailed>()(
  "HostedSignInFailed",
  { step: Schema.String, status: Schema.Number, body: Schema.String },
) {
  override get message() {
    return `Signing in failed at ${this.step}: HTTP ${this.status} ${this.body.slice(0, 400)}`;
  }
}

export type HostedProduct = "cloud" | "self-host";

export interface ClientAddress {
  readonly product: HostedProduct;
  readonly address: string;
}

export const newClientAddress = (product: HostedProduct): ClientAddress => {
  const [first = "0", second = "0"] = randomBytes(4).toString("hex").match(/.{4}/gu) ?? [];
  return { product, address: `2001:db8:${first}:${second}::1` };
};

export const clientAddressHeaders = (from: ClientAddress | undefined) =>
  from === undefined
    ? {}
    : from.product === "cloud"
      ? { "cf-connecting-ip": from.address }
      : { "x-forwarded-for": from.address };

export interface HostedSession {
  readonly email: string;
  readonly from?: ClientAddress;
  readonly cookies: Cookies.Cookies;
  readonly setCookies: ReadonlyArray<string>;
  readonly apiKey: Redacted.Redacted<string>;
  readonly organization: { readonly id: string; readonly slug: string };
}

const Created = Schema.Struct({
  status: Schema.Literal("ready"),
  organizations: Schema.NonEmptyArray(Schema.Struct({ id: Schema.String, slug: Schema.String })),
});
const CreatedKey = Schema.Struct({ key: Schema.NonEmptyString });

export const sessionClient = (
  baseUrl: string,
  cookies: Cookies.Cookies = Cookies.empty,
  from?: ClientAddress,
) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
    let jar = cookies;
    const client = http.pipe(
      HttpClient.mapRequest((request) =>
        request.pipe(
          HttpClientRequest.prependUrl(baseUrl),
          HttpClientRequest.setHeader("origin", baseUrl),
          HttpClientRequest.setHeader("cookie", Cookies.toCookieHeader(jar)),
          HttpClientRequest.setHeaders(clientAddressHeaders(from)),
        ),
      ),
      HttpClient.tap((response) =>
        Effect.sync(() => {
          jar = Cookies.merge(jar, response.cookies);
        }),
      ),
    );
    const send = <A, I>(
      step: string,
      request: HttpClientRequest.HttpClientRequest,
      schema: Schema.Codec<A, I>,
    ): Effect.Effect<A, HostedSignInFailed> =>
      client.execute(request).pipe(
        Effect.flatMap((response) =>
          response.text.pipe(
            Effect.flatMap((body) =>
              response.status >= 300
                ? Effect.fail(new HostedSignInFailed({ step, status: response.status, body }))
                : Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body).pipe(
                    Effect.mapError(
                      (error) =>
                        new HostedSignInFailed({
                          step,
                          status: response.status,
                          body: error.message,
                        }),
                    ),
                  ),
            ),
          ),
        ),
        Effect.catchTag("HttpClientError", (error) =>
          Effect.fail(new HostedSignInFailed({ step, status: 0, body: error.message })),
        ),
      );
    return { send, cookies: () => jar, from };
  });

const post = (path: string, body: unknown) =>
  HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(path), body);

const Organization = Schema.Struct({ id: Schema.String, slug: Schema.String });

const withApiKey = (
  session: Effect.Success<ReturnType<typeof sessionClient>>,
  email: string,
  organization: typeof Organization.Type,
) =>
  Effect.gen(function* () {
    const key = yield* session.send(
      "create API key",
      post("/api/auth/api-key/create", {
        name: "lab",
        metadata: { organization: organization.id },
      }),
      CreatedKey,
    );
    return {
      email,
      ...(session.from === undefined ? {} : { from: session.from }),
      cookies: session.cookies(),
      setCookies: Cookies.toSetCookieHeaders(session.cookies()),
      apiKey: Redacted.make(key.key),
      organization,
    } satisfies HostedSession;
  });

export const signInSelfHost = (options: {
  readonly baseUrl: string;
  readonly email: string;
  readonly password: Redacted.Redacted<string>;
  readonly organization: string;
  readonly from?: ClientAddress;
}) =>
  Effect.gen(function* () {
    const session = yield* sessionClient(options.baseUrl, Cookies.empty, options.from);
    yield* session.send(
      "first-run setup",
      post("/api/auth/self-host/setup", {
        name: "Lab Administrator",
        email: options.email,
        password: Redacted.value(options.password),
        organizationName: options.organization,
      }),
      Schema.Struct({ status: Schema.Literal(true) }),
    );
    const organizations = yield* session.send(
      "list organizations",
      HttpClientRequest.get("/api/auth/organization/list"),
      Schema.NonEmptyArray(Organization),
    );
    return yield* withApiKey(session, options.email, organizations[0]);
  });

export const signInSelfHostAgain = (options: {
  readonly baseUrl: string;
  readonly email: string;
  readonly password: Redacted.Redacted<string>;
  readonly apiKey: Redacted.Redacted<string>;
}) =>
  Effect.gen(function* () {
    const session = yield* sessionClient(options.baseUrl);
    yield* session.send(
      "sign in with the password",
      post("/api/auth/sign-in/email", {
        email: options.email,
        password: Redacted.value(options.password),
      }),
      Schema.Struct({ token: Schema.String }),
    );
    const organizations = yield* session.send(
      "list organizations",
      HttpClientRequest.get("/api/auth/organization/list"),
      Schema.NonEmptyArray(Organization),
    );
    return {
      email: options.email,
      cookies: session.cookies(),
      setCookies: Cookies.toSetCookieHeaders(session.cookies()),
      apiKey: options.apiKey,
      organization: organizations[0],
    } satisfies HostedSession;
  });

export const signInCloudByEmail = (options: {
  readonly baseUrl: string;
  readonly email: string;
  readonly team: string;
  readonly nextMail: (address: string, after: number) => Effect.Effect<Mail, unknown>;
  readonly sentBefore: number;
  readonly from?: ClientAddress;
}) =>
  Effect.gen(function* () {
    const session = yield* sessionClient(options.baseUrl, Cookies.empty, options.from);
    yield* session.send(
      "send sign-in code",
      post("/api/auth/email-otp/send-verification-otp", { email: options.email, type: "sign-in" }),
      Schema.Struct({ success: Schema.Literal(true) }),
    );
    const mail = yield* options
      .nextMail(options.email, options.sentBefore)
      .pipe(
        Effect.mapError(
          (cause) =>
            new HostedSignInFailed({ step: "read sign-in email", status: 0, body: String(cause) }),
        ),
      );
    const code = signInCode(mail);
    if (code === undefined)
      return yield* new HostedSignInFailed({
        step: "read sign-in code",
        status: 0,
        body: mail.subject,
      });
    yield* session.send(
      "sign in with code",
      post("/api/auth/sign-in/email-otp", { email: options.email, otp: Redacted.value(code) }),
      Schema.Struct({ token: Schema.String }),
    );
    const prepared = yield* session.send(
      "prepare onboarding",
      post("/api/onboarding/prepare", {}),
      Schema.Union([Created, Schema.Struct({ status: Schema.Literals(["draft", "invitation"]) })]),
    );
    const ready =
      prepared.status === "ready"
        ? prepared
        : yield* session.send(
            "create organization",
            post("/api/onboarding/create", { name: options.team, logo: null }),
            Created,
          );
    return yield* withApiKey(session, options.email, ready.organizations[0]);
  });

const Invitation = Schema.Struct({ id: Schema.String });

export interface HostedInvitee {
  readonly email: string;
  readonly cookies: Cookies.Cookies;
  readonly setCookies: ReadonlyArray<string>;
}

const invitee = (session: Effect.Success<ReturnType<typeof sessionClient>>, email: string) =>
  ({
    email,
    cookies: session.cookies(),
    setCookies: Cookies.toSetCookieHeaders(session.cookies()),
  }) satisfies HostedInvitee;

export const inviteToOrganization = (options: {
  readonly baseUrl: string;
  readonly session: HostedSession;
  readonly email: string;
  readonly role: "member" | "admin";
}) =>
  Effect.gen(function* () {
    const session = yield* sessionClient(options.baseUrl, options.session.cookies);
    return yield* session.send(
      "invite a member",
      post("/api/auth/organization/invite-member", {
        email: options.email,
        role: options.role,
        organizationId: options.session.organization.id,
        resend: true,
      }),
      Invitation,
    );
  });

export const registerSelfHostInvitee = (options: {
  readonly baseUrl: string;
  readonly name: string;
  readonly email: string;
  readonly password: Redacted.Redacted<string>;
  readonly invitation: string;
}) =>
  Effect.gen(function* () {
    const session = yield* sessionClient(options.baseUrl);
    yield* session.send(
      "register from the invitation",
      post("/api/auth/self-host/register", {
        name: options.name,
        email: options.email,
        password: Redacted.value(options.password),
        invitation: options.invitation,
      }),
      Schema.Struct({ status: Schema.Literal(true) }),
    );
    return invitee(session, options.email);
  });

export const signInCloudInvitee = (options: {
  readonly baseUrl: string;
  readonly email: string;
  readonly invitation: string;
  readonly accept: boolean;
  readonly nextMail: (address: string, after: number) => Effect.Effect<Mail, unknown>;
  readonly sentBefore: number;
  readonly from?: ClientAddress;
}) =>
  Effect.gen(function* () {
    const session = yield* sessionClient(options.baseUrl, Cookies.empty, options.from);
    yield* session.send(
      "send sign-in code",
      post("/api/auth/email-otp/send-verification-otp", { email: options.email, type: "sign-in" }),
      Schema.Struct({ success: Schema.Literal(true) }),
    );
    const mail = yield* options
      .nextMail(options.email, options.sentBefore)
      .pipe(
        Effect.mapError(
          (cause) =>
            new HostedSignInFailed({ step: "read sign-in email", status: 0, body: String(cause) }),
        ),
      );
    const code = signInCode(mail);
    if (code === undefined)
      return yield* new HostedSignInFailed({
        step: "read sign-in code",
        status: 0,
        body: mail.subject,
      });
    yield* session.send(
      "sign in with code",
      post("/api/auth/sign-in/email-otp", { email: options.email, otp: Redacted.value(code) }),
      Schema.Struct({ token: Schema.String }),
    );
    if (options.accept)
      yield* session.send(
        "accept the invitation",
        post("/api/auth/organization/accept-invitation", { invitationId: options.invitation }),
        Schema.Struct({ invitation: Invitation }),
      );
    return invitee(session, options.email);
  });

const wallClock = (product: string): ClockControl => {
  const seam = Effect.die(
    new MissingSeam({
      host: product,
      seam: "the product's clock runs inside workerd; time is not passed in as data",
    }),
  );
  return {
    t0: 0,
    now: Clock.currentTimeMillis,
    advance: () => seam,
    settle: Effect.void,
    sleeping: () => seam,
    fork: (work) => Effect.forkChild(work),
    pending: Effect.succeed([]),
  };
};

export const hostedHost = (options: {
  readonly product: "cloud" | "self-host";
  readonly baseUrl: string;
  readonly session: HostedSession;
}): Host & { readonly organization: HostedSession["organization"] } => {
  const client = (clientOptions: ClientOptions) =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
      const signedIn = (clientOptions.credential ?? "administrator") === "administrator";
      const headers: Record<string, string> = {};
      if (signedIn) headers.cookie = Cookies.toCookieHeader(options.session.cookies);
      headers.origin = clientOptions.origin ?? options.baseUrl;
      return HttpClient.mapRequest(
        http,
        HttpClientRequest.setHeaders({ ...headers, ...clientAddressHeaders(options.session.from) }),
      );
    });
  const mcp = Effect.gen(function* () {
    const call = <A>(operation: string, run: () => Promise<A>) =>
      Effect.tryPromise({
        try: run,
        catch: (error) =>
          new McpCallFailed({
            operation,
            message: error instanceof Error ? error.message : String(error),
          }),
      });
    const mcpClient = new Client({ name: "executor-lab", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${options.baseUrl}/mcp`), {
      fetch: freshConnectionFetch,
      requestInit: {
        headers: {
          authorization: `Bearer ${Redacted.value(options.session.apiKey)}`,
          ...clientAddressHeaders(options.session.from),
        },
      },
    });
    const connected: Omit<StreamableHTTPClientTransport, "sessionId"> = transport;
    yield* Effect.acquireRelease(
      call("initialize", () => mcpClient.connect(connected)),
      () => Effect.promise(() => mcpClient.close()),
    );
    return {
      listTools: call("tools/list", () => mcpClient.listTools()).pipe(
        Effect.map((result) =>
          result.tools.map(({ name, description }) => ({ name, description })),
        ),
      ),
      callTool: (name: string, input: Record<string, unknown>) =>
        call(`tools/call ${name}`, () => mcpClient.callTool({ name, arguments: input })),
    };
  });
  return {
    organization: options.session.organization,
    product: options.product,
    baseUrl: options.baseUrl,
    clock: wallClock(options.product),
    normaliser: makeNormaliser({ t0: 0, time: "wall" }),
    administratorCredential: options.session.apiKey,
    api: (api, clientOptions = {}) =>
      Effect.gen(function* () {
        const http = yield* client(clientOptions);
        return yield* HttpApiClient.make(api, { baseUrl: options.baseUrl }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
      }),
    http: (clientOptions = {}) =>
      client(clientOptions).pipe(
        Effect.map(HttpClient.mapRequest(HttpClientRequest.prependUrl(options.baseUrl))),
      ),
    mcp,
    background: {
      jobs: [],
      run: () =>
        Effect.fail(new MissingSeam({ host: options.product, seam: "background job trigger" })),
    },
  };
};
