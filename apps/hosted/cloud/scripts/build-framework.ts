import { generateFrameworkReference } from "../../../../packages/apps/scripts/reference.mjs";
import {
  readExecutorSkillDocuments,
  readNewFormatReference,
} from "@executor-js/app-templates/executor";
import { hostedApiRevision } from "@executor-js/hosted-server";
import { executorCloudApiDocument } from "../src/contracts/api.ts";
import { executorCloudApiDocument as executorCloudAppsApiDocument } from "../src/contracts/api-apps.ts";
import { builtApiOrigin } from "../src/contracts/browser.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { Effect, FileSystem, Option, Path } from "effect";

NodeRuntime.runMain(
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const root = yield* path.fromFileUrl(new URL("../../../../", import.meta.url));
    const generated = path.join(root, "apps/hosted/cloud/.generated");
    yield* fs.makeDirectory(generated, { recursive: true });
    const replace = (name: string, content: string) =>
      Effect.gen(function* () {
        const target = path.join(generated, name);
        const existing = yield* fs.readFileString(target).pipe(Effect.option);
        if (Option.isSome(existing) && existing.value === content) return;
        const staged = path.join(generated, `${name}.${process.pid}.staged`);
        yield* fs.writeFileString(staged, content);
        yield* fs.rename(staged, target);
      });
    const documents = yield* readExecutorSkillDocuments;
    const reference = yield* Effect.promise(() => generateFrameworkReference());
    const authoring = {
      ...Object.fromEntries(documents),
      "framework-reference.json": JSON.stringify(reference),
    };
    yield* replace("executor-authoring.json", JSON.stringify(authoring));
    yield* replace(
      "executor-authoring-apps.json",
      JSON.stringify({
        ...authoring,
        "new-format-framework-reference.json": yield* readNewFormatReference,
      }),
    );
    yield* replace(
      "executor-api-revision.json",
      JSON.stringify({
        revision: yield* hostedApiRevision(
          JSON.stringify(executorCloudApiDocument(builtApiOrigin)),
        ),
      }),
    );
    yield* replace(
      "executor-api-revision-apps.json",
      JSON.stringify({
        revision: yield* hostedApiRevision(
          JSON.stringify(executorCloudAppsApiDocument(builtApiOrigin)),
        ),
      }),
    );
  }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layerDigest])),
);
