import { Effect, Option, Result } from "effect";
import { isolateListingRoom } from "../src/contracts/declarations.ts";
import { AppCodeId, AppId, OwnerId } from "../src/contracts/shared.ts";
import {
  SourceCommit,
  SourceError,
  type AppSourceStorage,
  type SourceFiles,
} from "../src/contracts/source.ts";
import type { BlobStorage } from "../src/contracts/blobs.ts";
import type { Query } from "../src/implementation/database.ts";
import { makeListingRoom, makeRoomHold } from "../src/implementation/listing-room.ts";
import type { NotCompared } from "../src/contracts/executor.ts";
import { largestStored, makeSourceComparison } from "../src/implementation/source-comparison.ts";

const app = AppId.make("app_invoices");
const owner = OwnerId.make("local");
const code = AppCodeId.make("code_invoices");
const saved = SourceCommit.make("a".repeat(40));
const other = SourceCommit.make("b".repeat(40));

const filesOf = (characters: number): SourceFiles => [
  { path: "index.ts", content: "x".repeat(characters) },
];
const stored = (files: SourceFiles) => new TextEncoder().encode(JSON.stringify(files));

export { largestStored };

export interface Compared {
  readonly answered: true | NotCompared;
  readonly read: ReadonlyArray<string>;
}

export const comparison = (input: {
  readonly deploys: "files" | "saved commit" | "other commit";
  readonly replaces: "saved version" | "unsaved version";
  readonly sizes: { readonly saved: number; readonly running: number; readonly next: number };
  readonly limit: number;
  readonly room?: "free" | "taken";
  readonly builtPage?: number;
}): Effect.Effect<Compared> =>
  Effect.gen(function* () {
    const read: Array<string> = [];
    const running: SourceFiles = [
      ...filesOf(input.sizes.running),
      ...(input.builtPage === undefined
        ? []
        : [{ path: "ui/dist/index.html", content: "p".repeat(input.builtPage) }]),
    ];
    const row = {
      id: app,
      slug: "invoices",
      code,
      repository: code,
      owner,
      name: "Invoices",
      activeDeployment: "dpl_running",
      copiedFrom: null,
      createdAt: new Date(0),
      deploySequence: 1,
      activatedSequence: 1,
    };
    const version = {
      id: "dpl_running",
      code,
      owner,
      sourceCommit: input.replaces === "saved version" ? saved : null,
      build: "bld_running",
      createdAt: new Date(0),
      fileCount: 1,
      requirements: { accounts: {} },
    };
    const db = {
      findFirst: (table: string) => Effect.succeed(table === "apps" ? row : version),
    } as unknown as Query;
    const blobs = {
      stream: () => Effect.succeed(Option.some({ size: stored(running).length })),
      get: () =>
        Effect.sync(() => {
          read.push("running");
          return Option.some(stored(running));
        }),
    } as unknown as BlobStorage;
    const sources = {
      within: (_code, ref, bytes) =>
        Effect.suspend(() => {
          const name = ref === other ? "deployed commit" : "saved";
          const size = name === "saved" ? input.sizes.saved : input.sizes.next;
          if (size > bytes) return Effect.fail(new SourceError({ reason: "limit" }));
          read.push(name);
          return Effect.succeed({
            revision: { code, commit: ref === other ? other : saved },
            files: filesOf(size),
          });
        }),
    } satisfies Pick<AppSourceStorage, "within"> as unknown as AppSourceStorage;
    const room = makeListingRoom();
    if (input.room === "taken") {
      const { eachBytes, bytes } = isolateListingRoom.ordinary;
      yield* Effect.forEach(
        Array.from({ length: bytes / eachBytes }),
        () =>
          room.take({
            policy: isolateListingRoom,
            bytes: eachBytes,
            waitMillis: 0,
            yields: () => false,
            hold: makeRoomHold(),
          }),
        { discard: true },
      );
    }
    const compare = makeSourceComparison({ db, blobs, sources, room, policy: isolateListingRoom });
    const answer = yield* Effect.flatten(
      compare(
        {
          app,
          owner,
          characters: input.limit,
          ...(input.deploys === "files"
            ? { files: filesOf(input.sizes.next) }
            : { commit: input.deploys === "saved commit" ? saved : other }),
        },
        () => true,
      ),
    );
    return { answered: Result.isSuccess(answer) || answer.failure, read };
  });
