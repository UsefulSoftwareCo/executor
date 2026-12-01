import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { Api } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const manifest = (apps = "2.0.0-next.4") => ({
  path: "package.json",
  content: JSON.stringify({
    name: "locked",
    private: true,
    type: "module",
    dependencies: { apps, effect: "4.1.6" },
  }),
});

const entry = {
  path: "index.ts",
  content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "locked", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
};

const staleNpmLock = {
  path: "package-lock.json",
  content: JSON.stringify({ name: "locked", lockfileVersion: 3, packages: { "": {} } }),
};

const bunLockPinning = (version: string) => ({
  path: "bun.lock",
  content: `{
  "lockfileVersion": 1,
  "workspaces": {
    "": { "name": "locked", "dependencies": { "apps": "2.0.0-next.4", "effect": "4.1.6" } },
  },
  "packages": {
    "effect": ["effect@${version}", "", {}, "sha512-x"],
  }
}
`,
});

const pnpmLockTwoImporters = {
  path: "pnpm-lock.yaml",
  content: `lockfileVersion: '9.0'

importers:

  packages/other:
    dependencies:
      effect:
        specifier: 4.1.6
        version: 4.1.6

  .:
    dependencies:
      effect:
        specifier: 4.1.5
        version: 4.1.5

packages:

  effect@4.1.6:
    resolution: {integrity: sha512-x}

  effect@4.1.5:
    resolution: {integrity: sha512-y}
`,
};

const unreadableNpmLock = { path: "package-lock.json", content: "{ this is not json" };

layer(TestLive, { excludeTestServices: true })("Local app host, lockfiles", (it) => {
  it.effect(scenarios.localAppsHostLockfilesRead.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (label: string, files: ReadonlyArray<unknown>) =>
          session
            .send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name: `${label} ${crypto.randomUUID().slice(0, 8)}`, files },
              headers,
            )
            .pipe(Effect.map((answer) => ({ status: answer.status, body: answer.body })));
        const cases = {
          staleLockBesideAPin: yield* deploy("Stale lock beside a pin", [
            manifest(),
            entry,
            staleNpmLock,
            bunLockPinning("4.1.5"),
          ]),
          pnpmRootImporter: yield* deploy("pnpm root importer", [
            manifest(),
            entry,
            pnpmLockTwoImporters,
          ]),
          unreadableLock: yield* deploy("Unreadable lock", [manifest(), entry, unreadableNpmLock]),
          appsNotTheHosts: yield* deploy("Another apps version", [
            manifest("2.0.0-next.99"),
            entry,
          ]),
        };
        yield* evidence.json("lockfiles.json", cases);
        const message = (answer: { readonly body: unknown }) =>
          String((answer.body as { readonly message?: unknown } | null)?.message ?? "");
        expect(
          cases.staleLockBesideAPin.status,
          JSON.stringify(cases.staleLockBesideAPin.body),
        ).toBe(422);
        expect(
          message(cases.staleLockBesideAPin),
          "the bun.lock pin is read beside the stale lock",
        ).toContain("update bun.lock, which pins effect 4.1.5");
        expect(cases.pnpmRootImporter.status, JSON.stringify(cases.pnpmRootImporter.body)).toBe(
          422,
        );
        expect(message(cases.pnpmRootImporter), "pnpm's root importer decides").toContain(
          "update pnpm-lock.yaml, which pins effect 4.1.5",
        );
        expect(cases.unreadableLock.status, JSON.stringify(cases.unreadableLock.body)).toBe(422);
        expect(message(cases.unreadableLock)).toContain("package-lock.json cannot be read");
        expect(cases.appsNotTheHosts.status, JSON.stringify(cases.appsNotTheHosts.body)).toBe(422);
        expect(message(cases.appsNotTheHosts)).toContain("2.0.0-next.99");
      }),
    ),
  );
});
