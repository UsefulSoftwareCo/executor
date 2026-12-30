import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fetchPinned } from "../../../../ci/src/implementation/pinned-fetch.ts";
import { readWorkerdPin, workerdAssetOf, workerdArchivePath, workerdUrlOf } from "./workerd-pin.ts";

const archives = process.argv[2];
if (archives === undefined) {
  process.stderr.write("Usage: node apps/hosted/self-host/scripts/fetch-workerd.ts <directory>\n");
  process.exit(2);
}

const pin = await readWorkerdPin(join(import.meta.dirname, "..", "workerd.json"));
const asset = workerdAssetOf(pin, process.env.EXECUTOR_TARGET_ARCH ?? process.arch);
const file = workerdArchivePath(archives, pin, asset);
const started = performance.now();
const fetched = await fetchPinned(
  { url: workerdUrlOf(pin, asset), sha256: asset.sha256 },
  { attempts: 3, attemptMs: 30_000, log: (line) => process.stdout.write(`workerd ${line}\n`) },
);
await mkdir(dirname(file), { recursive: true });
await writeFile(`${file}.partial`, fetched.bytes);
await rename(`${file}.partial`, file);
process.stdout.write(
  `workerd ${pin.release} ${asset.name}: fetched in ${Math.round(performance.now() - started)} ms on attempt ${fetched.attempt}, into ${file}\n`,
);
