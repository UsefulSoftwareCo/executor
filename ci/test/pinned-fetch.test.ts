import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { fetchPinned, sha256Of, type Fetch } from "../src/implementation/pinned-fetch.ts";
import {
  bunFromArchive,
  bunPinFile,
  bunPlatformOf,
  bunPlatforms,
  parseBunPin,
} from "../src/implementation/bun-pin.ts";
import declarations from "./pinned-fetch.verifies.ts";

const Byte = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }));
const Answer = Schema.Literals([
  "pinned",
  "other bytes",
  "403",
  "404",
  "429",
  "500",
  "503",
  "timeout",
  "dropped",
]);
type Answer = typeof Answer.Type;
const transient: ReadonlySet<Answer> = new Set(["403", "429", "500", "503", "timeout", "dropped"]);

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

const fakeFetch = (answers: ReadonlyArray<Answer>, pinned: Uint8Array, other: Uint8Array) => {
  const asked: Array<string> = [];
  const fetch: Fetch = async (url) => {
    const answer = answers[asked.length] ?? "dropped";
    asked.push(url);
    if (answer === "timeout") throw named("TimeoutError", "The operation timed out");
    if (answer === "dropped") throw named("TypeError", "fetch failed");
    if (answer === "pinned") return new Response(pinned.slice(), { status: 200 });
    if (answer === "other bytes") return new Response(other.slice(), { status: 200 });
    return new Response("", { status: Number(answer) });
  };
  return { fetch, asked };
};

const zipOf = (
  entries: ReadonlyArray<{
    readonly name: string;
    readonly bytes: Uint8Array;
    readonly deflate: boolean;
  }>,
) => {
  const locals: Array<Buffer> = [];
  const central: Array<Buffer> = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = entry.deflate ? deflateRawSync(entry.bytes) : Buffer.from(entry.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(entry.deflate ? 8 : 0, 10);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(entry.bytes.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    central.push(header, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
};

const repositoryFile = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

tests(declarations, {
  "retries-only-what-a-retry-can-change": property(
    {
      answers: Schema.Array(Answer).check(Schema.isBetweenLength(1, 5)),
      bytes: Schema.Array(Byte).check(Schema.isBetweenLength(1, 32)),
      other: Schema.Array(Byte).check(Schema.isBetweenLength(1, 32)),
      attempts: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
    },
    ({ answers, bytes, other, attempts }) =>
      Effect.gen(function* () {
        const pinned = new Uint8Array(bytes);
        const wrong = new Uint8Array(other);
        const url = "https://releases.example/archive.zip";
        const { fetch, asked } = fakeFetch(answers, pinned, wrong);
        const result = yield* Effect.promise(() =>
          fetchPinned(
            { url, sha256: sha256Of(pinned) },
            { attempts, attemptMs: 1_000, fetch },
          ).then(
            (fetched) => ({ fetched }),
            (error: Error) => ({ error: error.message }),
          ),
        );
        const answered = Array.from(
          { length: attempts },
          (_, index) => answers[index] ?? "dropped",
        );
        const final = answered.findIndex((answer) => !transient.has(answer));
        const expectedCalls = final < 0 ? attempts : final + 1;
        expect(asked.length).toBe(expectedCalls);
        const decisive = final < 0 ? undefined : answered[final];
        const sameBytes = decisive === "other bytes" && sha256Of(wrong) === sha256Of(pinned);
        if (decisive === "pinned" || sameBytes) {
          expect("fetched" in result && [...result.fetched.bytes]).toEqual([...pinned]);
          expect("fetched" in result && result.fetched.attempt).toBe(expectedCalls);
        } else {
          expect("error" in result).toBe(true);
          expect("error" in result && result.error).toContain(url);
          if (decisive === "other bytes")
            expect("error" in result && result.error).toContain(`the pin is ${sha256Of(pinned)}`);
          if (decisive === undefined)
            expect("error" in result && result.error).toContain(`in ${attempts} attempts`);
        }
      }),
    { runs: 60 },
  ),
  "bun-is-pinned-once": property(
    {
      platform: Schema.Literals(["linux", "darwin", "win32"]),
      arch: Schema.Literals(["x64", "arm64"]),
      hasAvx2: Schema.Boolean,
    },
    ({ platform, arch, hasAvx2 }) =>
      Effect.sync(() => {
        const pin = parseBunPin(repositoryFile("ci/src/contracts/bun.json"));
        expect(bunPinFile.endsWith("ci/src/contracts/bun.json")).toBe(true);
        const chosen =
          platform === "win32" && arch === "arm64"
            ? undefined
            : bunPlatformOf(platform, arch, hasAvx2);
        if (chosen !== undefined) {
          expect(bunPlatforms).toContain(chosen);
          expect(pin.assets[chosen].name).toMatch(/^bun-[a-z0-9-]+\.zip$/u);
          if (platform === "linux" && arch === "x64")
            expect(chosen).toBe(hasAvx2 ? "linux-x64" : "linux-x64-baseline");
        } else expect(() => bunPlatformOf(platform, arch, hasAvx2)).toThrow("No pinned Bun");
        const elsewhere = {
          "apps/hosted/self-host/Dockerfile": /oven\/bun:(\d+\.\d+\.\d+)@/u,
          "scripts/remote/vm.sh": /^BUN_VERSION=(\d+\.\d+\.\d+)$/mu,
        };
        for (const [file, pattern] of Object.entries(elsewhere))
          expect([file, pattern.exec(repositoryFile(file))?.[1]]).toEqual([file, pin.version]);
        const workflows = [
          ".github/actions/gate-setup/action.yml",
          ".github/actions/suite-images/action.yml",
          ".github/actions/release-setup/action.yml",
          ".github/workflows/proof.yml",
          ".github/workflows/cloud-versions.yml",
          ".github/workflows/cloud-deploy.yml",
          ".github/workflows/scoreboard.yml",
        ];
        for (const file of workflows)
          expect([file, /setup-bun@|bun-version:/u.test(repositoryFile(file))]).toEqual([
            file,
            false,
          ]);
      }),
    { runs: 12 },
  ),
  "bun-comes-out-of-its-archive-unchanged": property(
    {
      bytes: Schema.Array(Byte).check(Schema.isBetweenLength(1, 256)),
      notice: Schema.Array(Byte).check(Schema.isBetweenLength(0, 64)),
      name: Schema.Literals(["bun", "bun.exe"]),
      folder: Schema.Literals(["bun-linux-x64/", "bun-windows-x64/", ""]),
      deflate: Schema.Boolean,
      noticeFirst: Schema.Boolean,
    },
    ({ bytes, notice, name, folder, deflate, noticeFirst }) =>
      Effect.sync(() => {
        const executable = { name: `${folder}${name}`, bytes: new Uint8Array(bytes), deflate };
        const other = {
          name: `${folder}LICENSE.md`,
          bytes: new Uint8Array(notice),
          deflate: !deflate,
        };
        const directory = {
          name: folder === "" ? "docs/" : folder,
          bytes: new Uint8Array(),
          deflate: false,
        };
        const zip = zipOf(
          noticeFirst ? [directory, other, executable] : [directory, executable, other],
        );
        const read = bunFromArchive(zip);
        expect(read.name).toBe(name);
        expect([...read.bytes]).toEqual(bytes);
        expect(() => bunFromArchive(zipOf([directory, other]))).toThrow("holds no bun executable");
      }),
    { runs: 40 },
  ),
});
