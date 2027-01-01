import { expect } from "@effect/vitest";
import { tests } from "@executor-js/lab";
import { runCheck, type CheckId } from "@executor-js/test-policy";
import { Effect } from "effect";
import declarations from "./lint-rules.verifies.ts";

const refuses =
  (check: CheckId, file: string, source: string, beside: Readonly<Record<string, string>> = {}) =>
  () =>
    Effect.gen(function* () {
      const run = yield* runCheck(check, {
        files: { ...beside, [file]: source },
        links: [".oxlintrc.jsonc"],
      });
      expect(run.output).toContain(`${check.replace("/", "(")})`);
      expect(run.output).toContain(file);
      expect(run.exitCode).not.toBe(0);
    });

tests(declarations, {
  "module-level-mutable-state": refuses(
    "executor/no-module-level-mutable-state",
    "apps/example/src/counter.ts",
    "export let counter = 0;\n",
  ),
  "manual-effect-runtime-in-tests": refuses(
    "executor/no-manual-effect-runtime-in-tests",
    "apps/example/test/run.test.ts",
    'import { Effect } from "effect";\n\nexport const run = Effect.runPromise(Effect.void);\n',
  ),
  "shared-wait-in-worker-initialization": refuses(
    "executor/no-shared-wait-in-worker-initialization",
    "apps/hosted/cloud/src/worker.ts",
    [
      'import { Deferred, Effect } from "effect";',
      "",
      "export default Worker.make(",
      '  "worker",',
      "  Effect.gen(function* () {",
      "    const ready = yield* Deferred.make<number>();",
      "    return { ready };",
      "  }),",
      ");",
      "",
    ].join("\n"),
  ),
  "shared-wait-in-module-state": refuses(
    "executor/no-shared-wait-in-module-state",
    "packages/example/src/running.ts",
    [
      'import { Deferred } from "effect";',
      "",
      "export const running = { count: 0, settled: Deferred.makeUnsafe<void>() };",
      "",
    ].join("\n"),
  ),
  "proof-forgery": refuses(
    "executor/no-proof-forgery",
    "apps/hosted/server/src/grant.ts",
    "export const grant = (value: unknown) => value as AdminProof;\n",
  ),
  "account-middleware-through-helper": refuses(
    "executor/account-middleware-through-helper",
    "apps/hosted/server/src/endpoint.ts",
    "export const listed = endpoint.middleware(RequireAccountRead);\n",
  ),
  "exportable-schema-pattern": refuses(
    "executor/exportable-schema-pattern",
    "packages/example/src/name.ts",
    'import { Schema } from "effect";\n\nexport const Name = Schema.String.check(Schema.isPattern(/^[a-z]+$/i));\n',
  ),
  "authored-code-through-adapter": refuses(
    "executor/authored-code-through-adapter",
    "packages/apps/src/implementation/call.ts",
    'import { Effect } from "effect";\n\nexport const call = (callback: () => Promise<number>) => Effect.promise(callback);\n',
  ),
  "secure-context-api": refuses(
    "executor/no-secure-context-api",
    "packages/ui/src/implementation/id.ts",
    "export const id = () => crypto.randomUUID();\n",
  ),
  "url-static-parse": refuses(
    "executor/no-url-static-parse",
    "packages/ui/src/implementation/host.ts",
    "export const host = (value: string) => URL.parse(value)?.host;\n",
  ),
  "sync-stdio-write": refuses(
    "executor/no-sync-stdio-write",
    "apps/example/src/print.ts",
    'import { writeSync } from "node:fs";\n\nexport const print = (line: string) => writeSync(1, line);\n',
  ),
  comments: refuses(
    "executor/no-comments",
    "packages/example/src/answer.ts",
    "// The answer is fixed.\nexport const answer = 42;\n",
  ),
  "test-waiting": refuses(
    "executor/no-test-waiting",
    "apps/example/test/wait.test.ts",
    "setTimeout(() => undefined, 10);\n",
  ),
  "test-wall-clock": refuses(
    "executor/no-test-wall-clock",
    "apps/example/test/clock.test.ts",
    "export const now = Date.now();\n",
  ),
  "test-timeout-or-retry": refuses(
    "executor/no-test-timeout-or-retry",
    "apps/example/test/retry.test.ts",
    'import { Effect } from "effect";\n\nexport const retried = Effect.retry(Effect.void, { times: 2 });\n',
  ),
  "skipped-or-focused-tests": refuses(
    "executor/no-skipped-or-focused-tests",
    "apps/example/test/skip.test.ts",
    'it.skip("is not run", () => undefined);\n',
  ),
  "pixel-assertions": refuses(
    "executor/no-pixel-assertions",
    "apps/example/test/pixels.test.ts",
    "export const compared = (page: unknown) => expect(page).toHaveScreenshot();\n",
  ),
  "journey-through-harness": refuses(
    "executor/journey-through-harness",
    "journeys/test/example.journey.ts",
    "export const step = { timeout: 5_000 };\n",
  ),
  "loading-query-through-settles": refuses(
    "executor/loading-counts-as-settling",
    "apps/hosted/web/src/contracts/example.ts",
    'export const listAtom = HostedClient.query("groups", "list", {}).pipe(revalidated);\n',
  ),
  "loading-fetch-through-settles": refuses(
    "executor/loading-counts-as-settling",
    "apps/hosted/self-host/web/src/contracts/example.ts",
    "export const configAtom = BrowserAtoms.atom(authRequest(() => load()));\n",
  ),
  "loading-effect-through-settles": refuses(
    "executor/loading-counts-as-settling",
    "packages/ui/src/contracts/example.ts",
    "export const loadedAtom = Atom.make(Effect.tryPromise({ try: load, catch: fail }));\n",
  ),
  "leaving-through-settle": refuses(
    "executor/loading-counts-as-settling",
    "apps/hosted/web/src/implementation/components/example.tsx",
    'export const leave = () => window.location.replace("/");\n',
  ),
  "run-through-settled": refuses(
    "executor/loading-counts-as-settling",
    "apps/hosted/web/src/implementation/pages/example.tsx",
    "export const finish = (work: Effect.Effect<void>) => Effect.runPromiseExit(work);\n",
  ),
  "loading-mutation-through-settled": refuses(
    "executor/loading-counts-as-settling",
    "apps/local/web/src/implementation/pages/example.tsx",
    'export const useRemove = () => useAtomSet(removeAtom, { mode: "promiseExit" });\n',
  ),
  "lab-browser-as-person": refuses(
    "executor/lab-browser-as-person",
    "lab/src/implementation/example.ts",
    "export const open = (browser: Browser) => browser.newContext({});\n",
  ),
  "harness-requests-on-fresh-connections": refuses(
    "executor/harness-requests-on-fresh-connections",
    "lab/src/implementation/example.ts",
    'export const ask = () => fetch("http://127.0.0.1:1/");\n',
  ),
  "one-name-per-layer": refuses(
    "executor/one-name-per-layer",
    "apps/example/src/infrastructure/billing.ts",
    "export const billingBindings = {};\n",
    { "apps/example/src/implementation/billing.ts": "export const billing = {};\n" },
  ),
  "through-surface": refuses(
    "test-policy/through-surface",
    "apps/example/test/files.test.ts",
    'import { readFileSync } from "node:fs";\n\nexport const read = readFileSync;\n',
  ),
  "no-browser-in-tests": refuses(
    "test-policy/no-browser-in-tests",
    "apps/example/test/page.test.ts",
    'import { launchBrowser } from "@executor-js/lab";\n\nexport const browser = launchBrowser;\n',
  ),
  "declares-what-it-verifies": refuses(
    "test-policy/declares-what-it-verifies",
    "apps/example/test/plain.test.ts",
    'import { it } from "vitest";\n\nit("runs", () => undefined);\n',
  ),
  "product-branch-flag": refuses(
    "executor/no-product-branch-flag",
    "packages/ui/src/implementation/header.tsx",
    "export const Header = ({ isCloud }: { isCloud: boolean }) => (isCloud ? 'a' : 'b');\n",
  ),
  "sdk-promise-import": refuses(
    "executor/no-sdk-promise-import",
    "apps/example/src/server.ts",
    'import { createExecutor } from "@executor-js/sdk";\n\nexport const start = createExecutor;\n',
  ),
  "effect-in-author-apps": refuses(
    "executor/no-effect-in-author-apps",
    "playground/demo-apps/example/index.ts",
    'import { Schema } from "effect";\n\nexport const Name = Schema.String;\n',
  ),
  "custom-fetch-builds-a-fresh-client": refuses(
    "executor/custom-fetch-builds-a-fresh-client",
    "packages/example/src/client.ts",
    [
      'import { Layer } from "effect";',
      'import { FetchHttpClient } from "effect/http";',
      "",
      "export const client = (send: typeof fetch) =>",
      "  FetchHttpClient.layer.pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, send)));",
      "",
    ].join("\n"),
  ),
});
