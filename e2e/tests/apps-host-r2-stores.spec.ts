import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })("app host stores on R2", (it) => {
  it.effect(
    "keeps builds, each organisation's vendor sets, pages and versions apart and in their place",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/r2-stores.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed).toEqual({
          builds: {
            kept: '{"mainModule":"a.js"}',
            missing: null,
            keys: ["builds/bld_one.json"],
          },
          vendorApart: {
            firstHas: true,
            secondHas: false,
            secondReads: null,
            firstAfterSecondWrote: '{"effect.js":"first"}',
            firstListsOnlyItsOwn: true,
          },
          vendorListing: { listedAll: true, dated: true, left: 4, escapeRefused: true },
          pages: {
            files: ["assets/a.js", "assets/b.js", "index.html"],
            secondIndex: "<p>two</p>",
            kept: "one",
            keptBeforeActivation: false,
            keptPublic: false,
            keptDocument: false,
            keptCaching: { builtIn: true, named: false },
            otherApp: false,
            onlyRetainedLeft: true,
            droppedBuildGone: true,
          },
          pageRewritten: { oldFileGone: true },
          pagePaths: { refusedPaths: 6, outside: true, notAnId: true },
          versions: {
            kept: 50,
            first: "v51",
            oldestDropped: true,
            newest: "bld_v51",
            forgotten: 0,
          },
          versionReads: {
            withTenKept: 0,
            withFiftyKept: 0,
            listing: {
              bytesRead: 0,
              kept: 50,
              newest: { id: "v50", owner: "org_one", createdAt: 50, fileCount: 1 },
            },
          },
          control: {
            buildRead: 200,
            buildMissing: 404,
            buildWrite: 405,
            vendorWrite: 405,
            vendorHead: 200,
            vendorOrganisationSet: 404,
            vendorBadKey: 404,
            vendorRead: '{"m":"platform"}',
          },
          platformSets: {
            buildsRetired: { kept: 0, removed: 1, removedBytes: 27 },
            pruned: { kept: 0, removed: 0 },
            hostReads: '{"m":"published"}',
            hostListsNothingToPrune: 0,
            publisherLists: 1,
            hostWriteRefused: "PlatformVendorSetsAreFixed",
            hostRemoveRefused: "PlatformVendorSetsAreFixed",
            publisherRemoveRefused: "PlatformVendorSetsAreFixed",
            left: ["vendor/platform/" + "d".repeat(64) + ".json"],
          },
        });
      }),
  );
});
