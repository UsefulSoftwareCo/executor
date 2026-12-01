import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const refused = (reason: string) =>
  expect.objectContaining({ ok: false, error: expect.objectContaining({ reason }) });

interface Seen {
  readonly [key: string]: unknown;
  readonly tricks: ReadonlyArray<{ path: string; read: string; wrote: string }>;
  readonly intruderKeys: ReadonlyArray<string>;
  readonly lookalikes: { readonly rootList: { readonly value: ReadonlyArray<string> } };
  readonly halfway: Readonly<
    Record<string, { readonly error?: { readonly message: string }; readonly value?: unknown }>
  >;
  readonly afterRemoval: { readonly left: ReadonlyArray<string> };
  readonly sameEntry: unknown;
  readonly partialRemove: unknown;
  readonly leftAfterPartial: number;
  readonly refusedPurgeSeen: {
    readonly refused: unknown;
    readonly keptBefore: number;
    readonly keptAfter: number;
    readonly purgedAgain: unknown;
    readonly leftAfterRetry: number;
  };
  readonly ledger: { readonly worst: { readonly overBy: number; readonly writeBytes: number } };
}

layer(NodeServices.layer, { excludeTestServices: true })("an app's files on R2", (it) => {
  it.effect(
    "an app's files on R2 work like local files, stay under its own prefix by every path trick, keep their limits, and go with the app",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/r2-files.ts"]),
        );
        const seen = (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        )) as unknown as Seen;

        const MiB = 1024 * 1024;
        expect(seen.ledger, "the host's count of an app's bytes").toMatchObject({
          rooms: [4 * MiB, 4 * MiB, 2 * MiB, 0],
          overAsked: refused("TooLarge"),
          afterConcurrent: { stored: 8 * MiB, counted: 8 * MiB },
          afterLost: { stored: 8 * MiB, recounted: 8 * MiB, roomWhileLost: 2 * MiB },
        });
        expect(
          seen.ledger.worst.overBy,
          "a write still running when its ticket went stale passes the limit by at most one write",
        ).toBeLessThanOrEqual(seen.ledger.worst.writeBytes);

        expect(seen.basics).toMatchObject({
          write: { ok: true, change: "5" },
          read: "hello",
          stat: { ok: true, value: { type: "File", size: 5 } },
          rootStat: { ok: true, value: { type: "Directory" } },
          missingParent: refused("NotFound"),
          mkdir: { ok: true },
          mkdirAgain: refused("AlreadyExists"),
          mkdirDeepRefused: refused("NotFound"),
          mkdirDeep: { ok: true },
          list: { ok: true, value: ["d", "hello.txt", "p"] },
          listDir: { ok: true, value: ["one.txt"] },
          listFile: refused("BadResource"),
          readDir: refused("BadResource"),
          readMissing: refused("NotFound"),
          exclusive: refused("AlreadyExists"),
          unsupported: refused("Unsupported"),
        });

        expect(seen.unknown, "a body of unknown length goes up in parts").toMatchObject({
          answer: { ok: true, change: String(20 * 1024 * 1024 + 123) },
          size: 20 * 1024 * 1024 + 123,
          exact: true,
          multipart: 1,
          range: true,
        });
        expect(seen.appends).toMatchObject({
          small: { ok: true, change: "3" },
          text: "one,two",
          big: { ok: true, change: String(1024 * 1024) },
          bigSize: 21 * 1024 * 1024 + 123,
          bigHead: true,
          bigTail: true,
        });

        expect(seen.limitsSeen).toMatchObject({
          oneWrite: refused("TooLarge"),
          leftNoPartial: [],
          fits: { ok: true },
          fits2: { ok: true },
          fits3: { ok: true },
          appFull: refused("TooLarge"),
          roomFromHost: refused("TooLarge"),
          roomFromHostFits: { ok: true, change: "4" },
          usage: { ok: true, value: 3 * 1024 * 1024 },
        });
        expect(
          seen.roomInjection,
          "an app's path cannot set the room the host gives",
        ).toMatchObject({
          roomParams: ["2"],
          path: "/x.bin&room=99999999999",
          write: refused("TooLarge"),
          keysWithAmpersand: [],
        });

        const tricks = seen.tricks;
        for (const trick of tricks) {
          expect(trick.read, `${trick.path} reads nothing of another's`).not.toMatch(/^read /u);
          if (trick.path.startsWith("/%2"))
            expect(["NotFound", "ok"], `${trick.path} is a name inside the app`).toContain(
              trick.wrote,
            );
          else expect(trick.wrote, `${trick.path} is refused`).toBe("BadResource");
        }
        expect(seen.copyOut).toEqual(refused("BadResource"));
        expect(seen.renameIn).toEqual(refused("BadResource"));
        expect(seen.keysOutsideItsOwn).toEqual([]);
        expect(seen.intruderKeys, "anything an app wrote is under its own prefix").toEqual(
          seen.intruderKeys.filter((key) => key.startsWith("app_a/")),
        );
        expect(seen.bStill).toEqual({
          secret: "b's secret",
          build: "platform build",
          vendor: "platform vendor set",
          keys: ["app_b/inner/", "app_b/inner/deep.txt", "app_b/secret.txt"],
        });
        expect(seen.lookalikes, "ids that differ by case or a suffix are other apps").toMatchObject(
          {
            caseRead: refused("NotFound"),
            upperSeesOwn: "upper",
            nearRead: refused("NotFound"),
            slashApp: refused("BadResource"),
            dotApp: refused("BadResource"),
          },
        );
        expect(seen.lookalikes.rootList.value).not.toContain("case.txt");

        expect(seen.moves).toMatchObject({
          copyFile: { ok: true, change: "5" },
          copyExists: refused("AlreadyExists"),
          copyDir: { ok: true, change: "3" },
          copyDirList: { ok: true, value: ["a.txt", "b.txt"] },
          renameFile: { ok: true },
          renamedText: "hello",
          oldGone: refused("NotFound"),
          intoItself: refused("BadResource"),
          ontoItself: { ok: true, change: null },
          ontoItselfText: "hello",
        });
        expect(
          seen.partialRemove,
          "a recursive remove that stops halfway answers with the bytes it removed",
        ).toEqual({
          ok: false,
          error: {
            reason: "BadResource",
            message: expect.stringMatching(/^Removing \/many stopped after 1000 of 1002 objects/u),
          },
          change: "-999",
        });
        expect(seen.leftAfterPartial).toBe(2);
        expect(
          seen.refusedPurgeSeen.refused,
          "a purge whose second batch the store refuses is not reported as done",
        ).toMatchObject({ ok: false });
        expect(
          seen.refusedPurgeSeen.keptAfter,
          "a purge the store stops partway has removed some of the app's files and kept the rest",
        ).toBeLessThan(seen.refusedPurgeSeen.keptBefore);
        expect(seen.refusedPurgeSeen.purgedAgain, "the removal's retry purges again").toMatchObject(
          {
            ok: true,
          },
        );
        expect(
          seen.refusedPurgeSeen.leftAfterRetry,
          "and takes the files the first attempt left",
        ).toBe(0);
        expect(seen.sameEntry, "a move or copy onto the entry itself changes nothing").toEqual({
          spelled: { ok: true, value: null, change: null },
          spelledText: "spelled",
          copy: { ok: true, value: null, change: null },
          copyText: "copied",
          missing: refused("NotFound"),
        });
        const halfway = seen.halfway;
        expect(halfway.answer).toEqual(refused("BadResource"));
        expect(halfway.answer!.error!.message).toMatch(
          /^Renaming \/src to \/moved stopped after 2 of 3 objects, because Executor Cloud renames a directory one file at a time: .* The files already moved are under \/moved; the rest are still under \/src\.$/u,
        );
        expect(halfway.movedList).toMatchObject({ value: ["a.txt"] });
        expect(halfway.srcList).toMatchObject({ value: ["b.txt"] });

        expect(seen.removal).toMatchObject({
          nonEmpty: refused("BadResource"),
          recursive: { ok: true, change: "-3" },
          file: { ok: true, change: "-5" },
          missing: refused("NotFound"),
        });
        const left = seen.afterRemoval.left;
        expect(
          left.filter((key) => key.startsWith("app_a/")),
          "removing an app removes its files",
        ).toEqual([]);
        expect(left.filter((key) => key.startsWith("app_b/"))).toEqual([]);
        expect(left).toEqual(
          expect.arrayContaining([
            "builds/bld_secret.json",
            "vendor/org_b/set.json",
            "App_a/case.txt",
            "app_a1/near.txt",
          ]),
        );
      }),
  );
});
