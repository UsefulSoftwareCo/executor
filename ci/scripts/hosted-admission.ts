import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const args = process.argv.slice(2);

const session = spawnSync(process.execPath, ["ci/scripts/hosted-session.ts"], {
  cwd: root,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});
process.stdout.write(session.stdout);
const line = session.stdout
  .split("\n")
  .find((candidate) => candidate.startsWith("hosted session ready: "));
if (session.status !== 0 || line === undefined) {
  process.stderr.write(
    `hosted admission: the self-host image or the Cloud template did not build (exit ${session.status}); no run started\n`,
  );
  process.exit(1);
}
const ready = JSON.parse(line.slice("hosted session ready: ".length)) as {
  readonly image: string;
  readonly startMs: number;
};
process.stdout.write(
  `hosted admission: the self-host image and the Cloud template are built after ${(ready.startMs / 1000).toFixed(1)} s; every run below starts its own Cloud from them\n`,
);
const code = await new Promise<number>((resolve) => {
  const admission = spawn(
    process.execPath,
    ["scripts/test-admission.ts", "--config", "vitest.hosted.config.ts", ...args],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, LAB_HOSTED_SELF_HOST_IMAGE: ready.image },
    },
  );
  admission.once("exit", (exit) => resolve(exit ?? 1));
});
process.exit(code);
