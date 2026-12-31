import { expect } from "@effect/vitest";
import { hostedProduct, movingSelfHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./default-app-origin.verifies.ts";

const managedLabel = "Your Executor access";

const App = Schema.Struct({
  id: Schema.String,
  copiedFrom: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  requirements: Schema.Struct({
    accounts: Schema.Struct({ service: Schema.Struct({ provider: Schema.String }) }),
  }),
});
const Source = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({ path: Schema.String, content: Schema.optional(Schema.String) }),
  ),
});
const Link = Schema.Struct({
  account: Schema.Struct({ id: Schema.String, label: Schema.String, provider: Schema.String }),
});

const ApiKey = Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) });
const ApiKeys = Schema.Union([
  Schema.Array(ApiKey),
  Schema.Struct({ apiKeys: Schema.Array(ApiKey) }),
]);
const Called = Schema.Struct({
  structuredContent: Schema.Struct({
    execution: Schema.Struct({
      value: Schema.Tuple([
        Schema.Struct({
          ok: Schema.Boolean,
          value: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String }))),
          error: Schema.optionalKey(Schema.Unknown),
        }),
      ]),
    }),
  }),
});

type SiteHost = Effect.Success<typeof movingSelfHost>["before"];

const managedKeys = (host: SiteHost) =>
  Effect.gen(function* () {
    const http = yield* host.http();
    const answer = yield* http.execute(HttpClientRequest.get("/api/auth/api-key/list")).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(ApiKeys)),
    );
    const keys = "apiKeys" in answer ? answer.apiKeys : answer;
    return keys
      .filter((key) => key.name === "Executor app (created automatically)")
      .map((key) => key.id);
  });

const defaultApp = (host: SiteHost) =>
  Effect.gen(function* () {
    const http = yield* host.http();
    const read = <A, I>(path: string, schema: Schema.Codec<A, I>) =>
      http.execute(HttpClientRequest.get(`/api/organizations/${host.organization.id}${path}`)).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      );
    const app = (yield* read("/apps", Schema.Array(App))).find(
      (listed) => listed.copiedFrom?.name === "executor",
    );
    if (app === undefined) return yield* Effect.die(new Error("no default Executor app"));
    const source = yield* read(`/apps/${app.id}/source`, Source);
    const links = yield* read(`/apps/${app.id}/accounts/user`, Schema.Array(Link));
    return {
      provider: source.files.find((file) => file.path === "provider.ts")?.content ?? "",
      required: app.requirements.accounts.service.provider,
      managed: links
        .filter((link) => link.account.label === managedLabel)
        .map((link) => link.account),
    };
  });

const revokeManagedKeys = (host: SiteHost) =>
  Effect.gen(function* () {
    const http = yield* host.http();
    for (const keyId of yield* managedKeys(host))
      yield* http.execute(
        HttpClientRequest.post("/api/auth/api-key/delete").pipe(
          HttpClientRequest.setHeader("origin", host.baseUrl),
          HttpClientRequest.bodyJsonUnsafe({ keyId }),
        ),
      );
  });

const listAppsThroughTheApp = (host: SiteHost) =>
  Effect.gen(function* () {
    const mcp = yield* host.mcp;
    const listed = yield* mcp.callTool("call", {
      calls: [{ path: "tools.executor.appManagement.list", input: {} }],
    });
    return Schema.decodeUnknownSync(Called)(listed).structuredContent.execution.value[0];
  });

tests(declarations, {
  "follows-a-new-public-url": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "self-host") return;
      const site = yield* movingSelfHost;
      const before = yield* defaultApp(site.before);
      const keysBefore = yield* managedKeys(site.before);
      expect(keysBefore).toHaveLength(1);
      expect(before.provider).toContain(`discover: "${site.before.baseUrl}/api"`);
      expect(before.managed.map((account) => account.provider)).toEqual([before.required]);

      const moved = yield* site.move;
      expect(moved.baseUrl).not.toBe(site.before.baseUrl);
      const after = yield* defaultApp(moved);
      expect(after.provider).toContain(`discover: "${moved.baseUrl}/api"`);
      expect(after.provider).not.toContain(site.before.baseUrl);
      expect(after.required).not.toBe(before.required);
      expect(after.managed.map((account) => account.provider)).toEqual([after.required]);
      expect(after.managed[0]?.id).toBe(before.managed[0]?.id);

      const listed = yield* listAppsThroughTheApp(moved);
      expect(listed.ok).toBe(true);
      expect(listed.value?.map((app) => app.name)).toContain("Executor");

      expect(yield* managedKeys(moved)).toEqual(keysBefore);
    }),

  "keeps-a-revoked-key-revoked": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "self-host") return;
      const site = yield* movingSelfHost;
      yield* revokeManagedKeys(site.before);
      expect(yield* managedKeys(site.before)).toEqual([]);

      const moved = yield* site.move;
      const after = yield* defaultApp(moved);
      expect(after.provider).toContain(`discover: "${moved.baseUrl}/api"`);
      expect(after.managed.map((account) => account.provider)).toEqual([after.required]);
      expect(yield* managedKeys(moved)).toEqual([]);

      const refused = yield* listAppsThroughTheApp(moved);
      expect(refused.ok).toBe(false);
      expect(JSON.stringify(refused.error)).toContain("Access was restored");
      expect(yield* managedKeys(moved)).toHaveLength(1);
      expect((yield* listAppsThroughTheApp(moved)).ok).toBe(true);
    }),
});
