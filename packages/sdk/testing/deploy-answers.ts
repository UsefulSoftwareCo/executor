import { emptyDatabase } from "@executor-js/lab";
import { Effect, Layer, Redacted } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { AppSlug } from "../src/contracts/app-slug.ts";
import type { Executor, ResourceLifecycle } from "../src/contracts/executor.ts";
import { AppCodeEntered, RuntimeProtocolFailed } from "../src/contracts/runtime.ts";
import {
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  ToolName,
  VersionId,
} from "../src/contracts/shared.ts";
import { failedBeforeSaving, nothingDeployed } from "../src/contracts/version.ts";
import { createExecutor } from "../src/implementation/create.ts";
import { database } from "../src/implementation/database.ts";
import { markdownRefusals } from "../src/implementation/markdown.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../src/implementation/runtime.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { memoryRepositories } from "../src/testing.ts";
import { OpenapiResponseError } from "../../apps/src/contracts/api-response-error.ts";
import { HostOperationFailed } from "../../apps/src/contracts/protocols/current.ts";

export { nothingDeployed };

const app = AppId.make("app_executor");
const code = AppCodeId.make("code_executor");
const owner = OwnerId.make("owner_acme");
export const installed = VersionId.make("dpl_installed");
export const changed = VersionId.make("dpl_changed");

const answered = (code: string, status: number, recovery?: OpenapiResponseError["recovery"]) =>
  new OpenapiResponseError({
    code,
    status,
    message: "What the API said.",
    ...(recovery === undefined ? {} : { recovery }),
  });
const advice = { action: "Correct the input.", instructions: "Read the error." };

export const refusals = {
  "failed build": answered("VersionBuildFailed", 422, failedBeforeSaving()),
  "refused input": answered("RequestInvalid", 400, advice),
  "build out of memory": answered("BuildMemoryExceeded", 422, advice),
};

export const unknown = {
  "no answer": new HostOperationFailed({
    source: "service",
    errorName: "TransportError",
    message: "The connection was closed before an answer arrived.",
  }),
  "no result from the runtime": new RuntimeProtocolFailed({ reason: "disconnected" }),
  "failed migration": answered("VersionBuildFailed", 422),
  "failed storage": answered("StorageError", 503, advice),
  "server error": answered("UnexpectedError", 500, advice),
};

export const deployAnswers = Effect.gen(function* () {
  const services = yield* Layer.build(
    Layer.mergeAll(emptyDatabase(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
  );
  return yield* Effect.gen(function* () {
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const db = database(storage);
    for (const id of [installed, changed])
      yield* db.create("deployments", {
        id,
        code,
        owner,
        build: BuildId.make(`bld_${id}`),
        requirements: { accounts: {} },
        createdAt: new Date(0),
        sourceCommit: null,
        fileCount: 1,
      });
    yield* db.create("apps", {
      id: app,
      code,
      repository: null,
      owner,
      name: "Executor",
      activeDeployment: installed,
      copiedFrom: null,
      createdAt: new Date(0),
      slug: AppSlug.make("executor"),
    });
    const state = { failure: undefined as unknown };
    const executor: Executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      hooks: {
        appResolving: () => Effect.succeed(new Set()),
        suppliedVersion: ({ version }) => Effect.succeed(version === installed),
      } satisfies Partial<ResourceLifecycle>,
      runtime: runtimeAdapter({
        inspect: () => Effect.succeed({ tools: [], routers: [] }),
        call: () =>
          Effect.gen(function* () {
            (yield* AppCodeEntered).entered();
            return yield* Effect.fail(state.failure);
          }),
      } as never),
    } as never);
    return (tool: string, version: VersionId, failure: unknown, input: object = {}) =>
      Effect.suspend(() => {
        state.failure = failure;
        return Effect.flip(
          executor.tools.call({ app, version, tool: ToolName.make(tool), input } as never),
        );
      });
  }).pipe(Effect.provide(services));
});
