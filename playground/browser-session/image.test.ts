import { expect, it } from "@effect/vitest";
import { readFile } from "node:fs/promises";
import { Schema } from "effect";

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");
const Versions = Schema.optionalKey(Schema.Record(Schema.String, Schema.String));
const Manifest = Schema.Struct({ dependencies: Versions, devDependencies: Versions });
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));
const decodeNpmLock = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      packages: Schema.Record(
        Schema.String,
        Schema.Struct({ ...Manifest.fields, version: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
);
const decodeBunLock = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      workspaces: Schema.Record(Schema.String, Manifest),
      packages: Schema.Record(
        Schema.String,
        Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.Unknown]),
      ),
    }),
  ),
);
// external: bun.lock is JSON with trailing commas.
const bunLock = async () => decodeBunLock((await read("bun.lock")).replace(/,(?=\s*[}\]])/gu, ""));
const npmLock = async () => decodeNpmLock(await read("packages/browser/package-lock.json"));

it("package-lock.json and bun.lock install the versions packages/browser/package.json names", async () => {
  const manifest = decodeManifest(await read("packages/browser/package.json"));
  const npm = await npmLock();
  const bun = await bunLock();
  const fix = (lock: string, name: string) =>
    `${lock} disagrees with packages/browser/package.json about ${name}; update the lock`;
  for (const field of ["dependencies", "devDependencies"] as const) {
    expect(npm.packages[""]?.[field], fix("packages/browser/package-lock.json", field)).toEqual(
      manifest[field],
    );
    expect(bun.workspaces["packages/browser"]?.[field], fix("bun.lock", field)).toEqual(
      manifest[field],
    );
    for (const [name, version] of Object.entries(manifest[field] ?? {})) {
      expect(
        npm.packages[`node_modules/${name}`]?.version,
        fix("packages/browser/package-lock.json", name),
      ).toBe(version);
      const resolved = bun.packages[`@executor-js/browser/${name}`] ?? bun.packages[name];
      expect(resolved?.[0], fix("bun.lock", name)).toBe(`${name}@${version}`);
    }
  }
});
