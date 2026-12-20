import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { LocalAppManagementApi, LocalFrameworkApi } from "@executor-js/local-server/app-management";
import { Effect, Schema } from "effect";
import declarations from "./package-registry.verifies.ts";

const Failure = Schema.Struct({ _tag: Schema.String, reason: Schema.String });

tests(declarations, {
  "no-package-registry": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const api = yield* host.api(LocalAppManagementApi);
      const framework = yield* host.api(LocalFrameworkApi);
      const { version } = yield* framework.framework.release({ params: {} });
      const name = "@local.executor.community/notes";
      const app = yield* api.appManagement.create({
        params: {},
        payload: {
          name: "Notes",
          files: [
            {
              path: "index.ts",
              content: `import { defineApp, router } from "apps";\nexport default defineApp({}, { tools: router({}) });\n`,
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name,
                version: "1.0.0",
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        },
      });
      const authoring = yield* api.appManagement.authoring({ params: { app: app.id } });
      expect(authoring.canEdit).toBe(true);
      const { revision } = yield* api.appManagement.source({ params: { app: app.id } });
      const refused = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
      const unsupported = { _tag: "PackageRegistryError", reason: "unsupported" };
      expect(
        yield* refused(
          api.appManagement.publishVersion({
            params: { app: app.id },
            payload: { commit: revision.commit },
          }),
        ),
      ).toEqual(unsupported);
      expect(
        yield* refused(
          api.appManagement.labelPackageVersion({
            params: {},
            payload: { package: name, version: "1.0.0", label: "yanked" },
          }),
        ),
      ).toEqual(unsupported);
      expect(yield* refused(api.appManagement.packages({ params: {} }))).toEqual(unsupported);
    }),
});
