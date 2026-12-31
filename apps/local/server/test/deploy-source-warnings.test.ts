import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./deploy-source-warnings.verifies.ts";

const first = `import { defineApp, object, query, router, string } from "apps";

const hello = query(
  { description: "Greet", input: object({}), output: string() },
  async () => "hello",
);

export default defineApp({}, { tools: router({ hello }) });
`;
const taxes = "\nexport const withTax = (amount: number) => Math.round(amount * 1.25);\n";
const labels = '\nexport const invoiceLabel = (id: string) => "Invoice " + id;\n';

const Release = Schema.Struct({ version: Schema.String });
const Deployed = Schema.Struct({
  warnings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
  app: Schema.Struct({ id: Schema.String }),
});
const Source = Schema.Struct({
  files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
});
const Workspace = Schema.Struct({ revision: Schema.Struct({ commit: Schema.String }) });
const ReadCall = Schema.fromJsonString(
  Schema.Struct({
    path: Schema.Struct({ app: Schema.String }),
    query: Schema.Record(Schema.String, Schema.String),
  }),
);

tests(declarations, {
  "a-left-out-change-comes-back": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const answer = <A>(
        schema: Schema.Codec<A, unknown>,
        request: HttpClientRequest.HttpClientRequest,
      ) =>
        client.execute(request).pipe(
          Effect.flatMap((response) => response.text),
          Effect.flatMap((text) =>
            Effect.map(
              Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text),
              (value) => ({
                text,
                value,
              }),
            ),
          ),
          Effect.scoped,
          Effect.orDie,
        );
      const release = yield* answer(Release, HttpClientRequest.get("/api/framework/release"));
      const filesOf = (index: string) => [
        { path: "index.ts", content: index },
        {
          path: "package.json",
          content: JSON.stringify({
            name: "invoices",
            private: true,
            type: "module",
            dependencies: { apps: release.value.version },
          }),
        },
      ];
      const deploy = (
        target: { readonly name: string } | { readonly app: string },
        index: string,
      ) =>
        answer(
          Deployed,
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
            owner: "local",
            ...target,
            files: filesOf(index),
          }),
        );
      const codes = (deployed: { readonly value: typeof Deployed.Type }) =>
        (deployed.value.warnings ?? []).map(({ code }) => code);

      const created = yield* deploy({ name: "Invoices" }, first);
      expect(codes(created)).toEqual([]);
      const { id } = created.value.app;

      const withTaxes = yield* deploy({ app: id }, first + taxes);
      expect(codes(withTaxes)).toEqual(["SourceNotSaved"]);

      const withLabels = yield* deploy({ app: id }, first + labels);
      expect(codes(withLabels)).toEqual(["RunningChangesLeftOut", "SourceNotSaved"]);
      expect(withLabels.text.startsWith('{"warnings":')).toBe(true);

      const said = withLabels.value.warnings?.[0]?.message ?? "";
      expect(said).toContain("index.ts");
      const call = yield* Schema.decodeUnknownEffect(ReadCall)(
        /apps\.source\((\{.*\})\)/u.exec(said)?.[1],
      ).pipe(Effect.orDie);
      const earlier = yield* answer(
        Source,
        HttpClientRequest.get(`/v1/apps/${call.path.app}/source`, { urlParams: call.query }),
      );
      expect(earlier.value.files.find(({ path }) => path === "index.ts")?.content).toBe(
        first + taxes,
      );

      expect(codes(yield* deploy({ app: id }, first + taxes + labels))).toEqual(["SourceNotSaved"]);
      const { value: workspace } = yield* answer(
        Workspace,
        HttpClientRequest.get(`/api/apps/${id}/workspace`),
      );
      const saving = (yield* deploy({ app: id }, first + taxes + labels)).value.warnings?.[0];
      const expected = /expected: "(\w+)"/u.exec(saving?.message ?? "")?.[1];
      expect(expected).toBe(workspace.revision.commit);
      yield* answer(
        Workspace,
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(`/api/apps/${id}/commits`), {
          expected,
          message: "Taxes and labels",
          files: filesOf(first + taxes + labels),
        }),
      );
      expect(codes(yield* deploy({ app: id }, first + taxes + labels))).toEqual([]);
    }),
});
