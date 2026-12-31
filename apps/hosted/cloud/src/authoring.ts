import { Effect } from "effect";
import authoring from "../.generated/executor-authoring.json" with { type: "json" };
import { Authoring } from "./infrastructure/authoring-worker.ts";
import { cloudObservability } from "./infrastructure/telemetry.ts";
import { appsPlatformEnabled } from "./infrastructure/apps-platform-setting.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { packedTexts } from "./implementation/packed-text.ts";
import { workerIdentity } from "./implementation/worker-identity.ts";

export default Authoring.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode(
        "Authoring",
        import.meta.url,
        workerBuild("authoring", { appsPlatform: yield* appsPlatformEnabled.pipe(Effect.orDie) }),
      )),
      ...(yield* cloudObservability),
      workersDev: false,
      env: yield* identityBindings("Authoring"),
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
    };
  }),
  Effect.map(workerIdentity, (identity) => {
    const files = packedTexts(authoring);
    return Authoring.of({ files: () => files, build: () => Effect.succeed(identity) });
  }),
);
