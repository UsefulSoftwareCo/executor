import type { DocumentRead, DocumentRenderContext } from "./contracts/dashboard.ts";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect } from "effect";
import { Dashboard } from "./infrastructure/dashboard-worker.ts";
import { cloudSite } from "./infrastructure/site.ts";
import { cloudObservability } from "./infrastructure/telemetry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { workerIdentity } from "./implementation/worker-identity.ts";
import { sendDocument } from "./implementation/document-transfer.ts";

const server = () =>
  import("@executor-js/hosted-cloud-web/server").then((module) => module.default);

type HeldRead = DocumentRead & { dup?: () => HeldRead; [Symbol.dispose]?: () => void };

const render =
  (execution: Cloudflare.WorkerExecutionContext["Service"]) =>
  (
    request: Request,
    context: DocumentRenderContext,
    read: HeldRead,
    body?: WritableStream<Uint8Array>,
  ) =>
    Effect.gen(function* () {
      const held = read.dup?.() ?? read;
      const release = Effect.sync(() => held[Symbol.dispose]?.());
      const origin = new URL(request.url).origin;
      const apiFetch: typeof globalThis.fetch = (input, init) => {
        const target =
          input instanceof Request
            ? new Request(input, init)
            : new Request(new URL(String(input), origin), init);
        return held(target.url, { method: target.method, headers: [...target.headers] });
      };
      const response = yield* Effect.promise(() =>
        server().then((renderer) => renderer.fetch(request, { context: { ...context, apiFetch } })),
      ).pipe(Effect.onError(() => release));
      const { head, sent } = sendDocument(response, body);
      yield* execution
        .waitUntil(
          Effect.promise(() => sent).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Dashboard document body ended early", cause),
            ),
            Effect.ensuring(release),
          ),
        )
        .pipe(Effect.provide(RuntimeContext.phantom));
      return head;
    });

export default Dashboard.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    const site = yield* cloudSite;
    return {
      ...(yield* workerCode("Dashboard", import.meta.url, workerBuild("dashboard"))),
      ...(yield* cloudObservability),
      workersDev: false,
      env: { EXECUTOR_SITE_BUILD: site.hash.output, ...(yield* identityBindings("Dashboard")) },
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
    };
  }),
  Effect.gen(function* () {
    const identity = yield* workerIdentity;
    const execution = yield* Cloudflare.WorkerExecutionContext;
    return Dashboard.of({
      render: render(execution),
      build: () => Effect.succeed(identity),
    });
  }),
);
