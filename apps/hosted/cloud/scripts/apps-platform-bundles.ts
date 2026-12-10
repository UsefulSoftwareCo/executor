import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const usage =
  "usage: node apps/hosted/cloud/scripts/apps-platform-bundles.ts <base uploads directory> [checkout]\n" +
  "In one checkout: check out the base, run `bun run --cwd apps/hosted/cloud worker-sizes --apps-off` and copy apps/hosted/cloud/.generated/worker-uploads aside (if the base predates `--apps-off`, unset `EXECUTOR_APPS_PLATFORM` and `EXECUTOR_APPS_PLATFORM_ORGANIZATIONS` before building and remove `*-apps.json` from that copy); check out the commit, build the same way, then run this with that copy. The directory matters: rolldown groups chunks differently in another one.";

const [baseArgument, currentArgument = "."] = process.argv.slice(2);
if (baseArgument === undefined) {
  console.error(usage);
  process.exit(2);
}

interface Upload {
  readonly bytes: number;
  readonly staticBytes: number;
  readonly sources: Readonly<Record<string, number>>;
  readonly modules?: Readonly<Record<string, string>>;
}

const uploads = async (directory: string) => {
  const found = new Map<string, Upload>();
  for (const file of (await readdir(directory)).filter((name) => name.endsWith(".json")).sort()) {
    const parsed = JSON.parse(await readFile(join(directory, file), "utf8")) as Upload;
    found.set(file.slice(0, -".json".length), {
      bytes: parsed.bytes,
      staticBytes: parsed.staticBytes,
      sources: parsed.sources,
      ...(parsed.modules === undefined ? {} : { modules: parsed.modules }),
    });
  }
  return found;
};

const base = await uploads(resolve(baseArgument));
const current = await uploads(
  join(resolve(currentArgument), "apps/hosted/cloud/.generated/worker-uploads"),
);
const differences: Array<string> = [];
for (const [worker, upload] of base) {
  const other = current.get(worker);
  if (other === undefined) {
    differences.push(`${worker}: built in the base, not in this checkout`);
    continue;
  }
  if (other.bytes !== upload.bytes)
    differences.push(`${worker}: uploads ${other.bytes} bytes, the base ${upload.bytes}`);
  if (other.staticBytes !== upload.staticBytes)
    differences.push(
      `${worker}: static imports ${other.staticBytes} bytes, the base ${upload.staticBytes}`,
    );
  if (upload.modules === undefined || other.modules === undefined)
    differences.push(
      `${worker}: ${upload.modules === undefined ? "the base" : "this checkout"} recorded no module digests, so equal sizes cannot show equal contents; build both with this checkout's worker-build.ts`,
    );
  else
    for (const name of [
      ...new Set([...Object.keys(upload.modules), ...Object.keys(other.modules)]),
    ].sort())
      if (upload.modules[name] !== other.modules[name])
        differences.push(
          `${worker}: module ${name} ${
            other.modules[name] === undefined
              ? "is only in the base"
              : upload.modules[name] === undefined
                ? "is only in this checkout"
                : `has sha256 ${other.modules[name].slice(0, 12)}, the base ${upload.modules[name].slice(0, 12)}`
          }`,
        );
  const names = new Set([...Object.keys(upload.sources), ...Object.keys(other.sources)]);
  for (const name of [...names].sort())
    if (upload.sources[name] !== other.sources[name])
      differences.push(
        `${worker}: ${name} is ${other.sources[name] ?? "absent"} bytes, the base ${upload.sources[name] ?? "absent"}`,
      );
}
for (const worker of current.keys())
  if (!base.has(worker)) differences.push(`${worker}: built in this checkout, not in the base`);

if (differences.length > 0) {
  console.error(
    `Today's Workers differ from the base:\n${differences
      .slice(0, 40)
      .map((line) => `  - ${line}`)
      .join("\n")}${differences.length > 40 ? `\n  … and ${differences.length - 40} more` : ""}`,
  );
  process.exit(1);
}
console.log(
  `Today's Workers are the same as the base: ${[...base.entries()]
    .map(
      ([worker, upload]) =>
        `${worker} ${upload.bytes} bytes in ${Object.keys(upload.modules ?? {}).length} identical modules`,
    )
    .join(", ")}.`,
);
