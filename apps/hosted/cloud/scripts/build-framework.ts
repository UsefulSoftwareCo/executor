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
import { Effect, FileSystem, Path } from "effect";

NodeRuntime.runMain(
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const root = yield* path.fromFileUrl(new URL("../../../../", import.meta.url));
    yield* fs.makeDirectory(path.join(root, "apps/hosted/cloud/.generated"), { recursive: true });
    const documents = yield* readExecutorSkillDocuments;
    const reference = yield* Effect.promise(() => generateFrameworkReference());
    const authoring = {
      ...Object.fromEntries(documents),
      "framework-reference.json": JSON.stringify(reference),
    };
    yield* fs.writeFileString(
      path.join(root, "apps/hosted/cloud/.generated/executor-authoring.json"),
      JSON.stringify(authoring),
    );
    yield* fs.writeFileString(
      path.join(root, "apps/hosted/cloud/.generated/executor-authoring-apps.json"),
      JSON.stringify({
        ...authoring,
        "new-format-framework-reference.json": yield* readNewFormatReference,
      }),
    );
    yield* fs.writeFileString(
      path.join(root, "apps/hosted/cloud/.generated/executor-api-revision.json"),
      JSON.stringify({
        revision: yield* hostedApiRevision(
          JSON.stringify(executorCloudApiDocument(builtApiOrigin)),
        ),
      }),
    );
    yield* fs.writeFileString(
      path.join(root, "apps/hosted/cloud/.generated/executor-api-revision-apps.json"),
      JSON.stringify({
        revision: yield* hostedApiRevision(
          JSON.stringify(executorCloudAppsApiDocument(builtApiOrigin)),
        ),
      }),
    );
  }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layerDigest])),
);
