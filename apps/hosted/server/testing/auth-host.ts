import { expect } from "@effect/vitest";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { organization } from "better-auth/plugins/organization";
import { Effect, Option } from "effect";
import { authOptions } from "../src/implementation/auth.ts";
import type { ImpersonationPolicy } from "../src/implementation/impersonation-policy.ts";
import type { SessionObserver } from "../src/implementation/impersonation.ts";
import { provisionHostedOAuthResources } from "../src/implementation/mcp-oauth.ts";

export const origin = "https://executor.example";
const hostedOrigins = {
  origin,
  resourceOrigins: { mcp: [origin], api: [origin] },
  issuer: `${origin}/api/auth`,
} as const;
type Row = Record<string, unknown>;

export const startAuthHost = (
  impersonation: ImpersonationPolicy,
  added: {
    readonly plugins: BetterAuthPlugin[];
    readonly tables: ReadonlyArray<string>;
    readonly observer?: SessionObserver;
  } = {
    plugins: [],
    tables: [],
  },
) =>
  Effect.promise(async () => {
    const tables: Record<string, Array<Row>> = {};
    for (const table of [
      "user session account verification rateLimit apikey organization member invitation",
      "mcpGrant mcpConnection oauthClient oauthResource oauthClientResource oauthConsent",
      "oauthAccessToken oauthRefreshToken deviceCode",
      ...added.tables,
    ].flatMap((names) => names.split(" ")))
      tables[table] = [];
    let unreadable: string | undefined;
    const database: typeof memory = (options) => {
      const adapter = memory(options);
      return {
        ...adapter,
        create: async (input) =>
          adapter.create(
            input.model === "mcpGrant"
              ? { ...input, data: { connection: null, mode: null, toolMode: null, ...input.data } }
              : input.model === "mcpConnection"
                ? { ...input, data: { toolMode: null, ...input.data } }
                : input,
          ),
        findOne: async (query) => {
          if (
            query.model === "user" &&
            query.where.some(({ field, value }) => field === "id" && value === unreadable)
          )
            throw new Error("The user table cannot be read");
          return adapter.findOne(query);
        },
      };
    };
    const memory = memoryAdapter(tables);
    const build = (policy: ImpersonationPolicy) => {
      const base = authOptions(
        {
          url: origin,
          oauthRedirectUri: Option.none(),
          resourceOrigins: hostedOrigins.resourceOrigins,
          issuer: hostedOrigins.issuer,
          impersonation: policy,
        },
        [],
        added.observer,
      );
      return betterAuth({
        ...base,
        plugins: [organization(), ...base.plugins, ...added.plugins],
        emailAndPassword: { enabled: true },
        rateLimit: { enabled: false },
        logger: { disabled: true },
        database,
        secret: "a-secret-only-this-test-uses-0123456789",
      });
    };
    let auth = build(impersonation);
    const context = await auth.$context;
    await Effect.runPromise(provisionHostedOAuthResources(hostedOrigins, context));
    const browser = () => {
      const jar = new Map<string, string>();
      const send = async (
        method: "GET" | "POST",
        path: string,
        body?: unknown,
        extra: Readonly<Record<string, string>> = {},
      ) => {
        const response = await auth.handler(
          new Request(`${origin}/api/auth${path}`, {
            method,
            headers: {
              origin,
              cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
              ...(body === undefined || body instanceof URLSearchParams
                ? {}
                : { "content-type": "application/json" }),
              ...extra,
            },
            ...(body === undefined
              ? {}
              : { body: body instanceof URLSearchParams ? body : JSON.stringify(body) }),
          }),
        );
        for (const cookie of response.headers.getSetCookie()) {
          const [pair = ""] = cookie.split(";");
          const at = pair.indexOf("=");
          if (/max-age=0/iu.test(cookie)) jar.delete(pair.slice(0, at));
          else jar.set(pair.slice(0, at), pair.slice(at + 1));
        }
        return response;
      };
      const viewer = async (): Promise<string | number | null> => {
        const response = await send("GET", "/get-session");
        if (response.status !== 200) return response.status;
        const session: { user: { id: string } } | null = await response.json();
        return session?.user.id ?? null;
      };
      const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
      return { send, viewer, cookie };
    };
    const person = async (name: string) => {
      const own = browser();
      const response = await own.send("POST", "/sign-up/email", {
        name,
        email: `${name}@example.com`,
        password: "password-123456",
      });
      expect(response.status).toBe(200);
      const signedUp: { user: { id: string } } = await response.json();
      return { ...own, id: signedUp.user.id };
    };
    const owner = await person("owner");
    const created = await owner.send("POST", "/organization/create", {
      name: "Team",
      slug: "team",
      keepCurrentActiveOrganization: true,
    });
    expect(created.status).toBe(200);
    const { id: team }: { id: string } = await created.json();
    const admin = await person("admin");
    const setUser = (id: string, change: Row) =>
      context.adapter.update({
        model: "user",
        where: [{ field: "id", value: id }],
        update: change,
      });
    await setUser(admin.id, { role: "admin" });
    const join = (userId: string, role: string) =>
      context.adapter.create({
        model: "member",
        data: { organizationId: team, userId, role, createdAt: new Date(0) },
      });
    return {
      api: () => auth.api,
      tables,
      context,
      browser,
      person,
      owner,
      admin,
      team,
      setUser,
      join,
      breakReadsOf: (id: string | undefined) => {
        unreadable = id;
      },
      impersonate: async () => {
        const operator = browser();
        await operator.send("POST", "/sign-in/email", {
          email: "admin@example.com",
          password: "password-123456",
        });
        const started = await operator.send("POST", "/admin/impersonate-user", {
          userId: owner.id,
        });
        return { ...operator, status: started.status };
      },
      becomeSelfHost: () => {
        auth = build("off");
      },
    };
  });
