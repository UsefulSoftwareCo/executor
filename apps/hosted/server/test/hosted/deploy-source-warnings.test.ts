import { expect } from "@effect/vitest";
import { hostedAppTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { VersionId } from "@executor-js/sdk/contracts";
import { Effect } from "effect";
import declarations from "./deploy-source-warnings.verifies.ts";

const first = [
  `import { defineApp, object, string, query, router } from "apps";`,
  `const hello = query({ input: object({}), output: string() }, async () => "hello");`,
  `export default defineApp({}, { tools: router({ hello }) });`,
  "",
].join("\n");
const taxes = "export const withTax = (amount: number) => Math.round(amount * 1.25);\n";
const labels = 'export const invoiceLabel = (id: string) => "Invoice " + id;\n';

tests(declarations, {
  "a-left-out-change-comes-back": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const filesOf = (index: string) =>
        [
          { path: "index.ts", content: index },
          {
            path: "package.json",
            content: JSON.stringify({
              name: "invoices",
              type: "module",
              dependencies: { apps: release.version },
            }),
          },
        ] as const;
      const warmTheFreshServerUp = Effect.gen(function* () {
        const files = filesOf(first);
        const other = yield* api.appManagement.create({
          params: { organization },
          payload: { name: "Warm-up", files },
        });
        const target = { organization, app: other.id };
        yield* api.appManagement.deploy({ params: target, payload: { files } });
      });
      yield* warmTheFreshServerUp;
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: { name: "Invoices", files: filesOf(first) },
      });
      const params = { organization, app: app.id };
      const workspace = yield* api.appManagement.source({ params });
      const deploy = (index: string) =>
        api.appManagement.deploy({ params, payload: { files: filesOf(index) } });
      const codes = (deployed: {
        readonly warnings?: ReadonlyArray<{ readonly code: string; readonly message: string }>;
      }) =>
        (deployed.warnings ?? []).map(({ code, message }) =>
          code === "SourceNotCompared" ? message : code,
        );

      expect(codes(yield* deploy(first))).toEqual([]);
      const withTaxes = yield* deploy(first + taxes);
      expect(codes(withTaxes)).toEqual(["SourceNotSaved"]);

      const withLabels = yield* deploy(first + labels);
      expect(codes(withLabels)).toEqual(["RunningChangesLeftOut", "SourceNotSaved"]);
      const said = withLabels.warnings?.[0]?.message ?? "";
      const version = /"version":"([^"]+)"/u.exec(said)?.[1] ?? "";
      expect(version).toBe(withTaxes.version.id);
      const earlier = yield* api.apps.source({
        params,
        query: { version: VersionId.make(version) },
      });
      expect(earlier.files.find(({ path }) => path === "index.ts")).toMatchObject({
        content: first + taxes,
      });

      const both = first + taxes + labels;
      expect(codes(yield* deploy(both))).toEqual(["SourceNotSaved"]);
      const byCommit = yield* api.appManagement.deploy({
        params,
        payload: { commit: workspace.revision.commit },
      });
      expect(codes(byCommit)).toEqual(["RunningChangesLeftOut"]);

      const saved = yield* api.appManagement.commit({
        params,
        payload: {
          expected: workspace.revision.commit,
          message: "Taxes and labels",
          files: filesOf(both),
        },
      });
      const now = yield* api.appManagement.source({ params });
      expect(now.revision.commit).toBe(saved.revision.commit);
      const last = yield* api.appManagement.deploy({
        params,
        payload: { commit: saved.revision.commit },
      });
      expect(codes(last)).toEqual([]);
      expect(codes(yield* deploy(both))).toEqual([]);
    }),
});
