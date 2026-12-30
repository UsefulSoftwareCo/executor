import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Schema } from "effect";

const Result = Schema.fromJsonString(
  Schema.Struct({
    steps: Schema.Array(Schema.String),
    afterLeaving: Schema.Array(Schema.String),
    answers: Schema.Array(Schema.String),
    nextWaitedMs: Schema.Number,
  }),
);

export const roomAcrossRequests = async () => {
  const dir = await mkdtemp(join(tmpdir(), "listing-room-"));
  try {
    await build({
      entryPoints: [fileURLToPath(new URL("./listing-room-host.ts", import.meta.url))],
      outfile: join(dir, "host.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2023",
      logLevel: "silent",
    });
    const config = join(dir, "config.capnp");
    await writeFile(
      config,
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "host", worker = (
    compatibilityDate = "2026-07-30",
    modules = [(name = "host.js", esModule = embed "host.js")],
    bindings = [(name = "SELF", service = "host")],
  ))],
);`,
    );
    const workerd = fileURLToPath(new URL("../../../node_modules/.bin/workerd", import.meta.url));
    const { stdout, stderr } = await promisify(execFile)(workerd, ["test", config]);
    const log = stdout + stderr;
    return Schema.decodeUnknownSync(Result)(/RESULT (\{.*\})/u.exec(log)?.[1] ?? log);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
