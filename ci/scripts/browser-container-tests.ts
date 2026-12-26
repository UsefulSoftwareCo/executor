import { execFileSync, type StdioOptions } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const image = "executor-browser-tests";
const platform = ["--platform", "linux/amd64"];
const docker = (args: ReadonlyArray<string>, stdio: StdioOptions = "inherit", input?: string) =>
  execFileSync("docker", args, { cwd: root, stdio, ...(input === undefined ? {} : { input }) });

const bun = /--from=(oven\/bun:\S+)/u.exec(
  readFileSync(join(root, "apps/hosted/self-host/Dockerfile"), "utf8"),
)?.[1];
if (bun === undefined) throw new Error("The self-host Dockerfile names no Bun image");

// external: Docker's default seccomp profile blocks the namespaces the Chromium sandbox needs.
const profile = await fetch(
  "https://raw.githubusercontent.com/microsoft/playwright/v1.63.0/utils/docker/seccomp_profile.json",
).then(async (response) => Buffer.from(await response.arrayBuffer()));
if (
  createHash("sha256").update(profile).digest("hex") !==
  "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849"
)
  throw new Error("The Playwright seccomp profile does not match its digest");

docker(["build", ...platform, "-t", image, "packages/browser"]);
docker(
  ["build", ...platform, "-t", `${image}:bun`, "-"],
  ["pipe", "inherit", "inherit"],
  `FROM ${image}\nUSER root\nCOPY --from=${bun} /usr/local/bin/bun /usr/local/bin/bun\n`,
);

const work = mkdtempSync(join(tmpdir(), "browser-container-"));
try {
  const seccomp = join(work, "seccomp.json");
  await writeFile(seccomp, profile);
  // external: the host node_modules holds its platform's binaries, so only git's files go in.
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 },
  )
    .split("\0")
    .filter((file) => file !== "" && !file.startsWith(".local/") && existsSync(join(root, file)));
  const source = join(work, "source.tar");
  execFileSync("tar", ["-cf", source, "--null", "-T", "-"], {
    cwd: root,
    input: files.join("\0"),
    // external: macOS tar otherwise adds a ._ file for every extended attribute.
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const tests = readdirSync(join(root, "playground/browser-session"))
    .filter((name) => /^(?:managed|shared)\.test\.ts$|-browser\.test\.ts$/u.test(name))
    .map((name) => `playground/browser-session/${name}`);
  // external: a Docker VM may not share the checkout, so the sources go in as a tar stream.
  const input = openSync(source, "r");
  try {
    docker(
      [
        "run",
        "--rm",
        "--interactive",
        "--init",
        ...platform,
        "--security-opt",
        `seccomp=${seccomp}`,
        "--shm-size=1g",
        "--user=root",
        `${image}:bun`,
        "sh",
        "-ec",
        `mkdir /repository
cd /repository
tar -xf -
bun install --frozen-lockfile --ignore-scripts
chown -R node:node /repository
exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node node_modules/.bin/vitest run --config playground/browser-session/vitest.config.ts ${tests.join(" ")}`,
      ],
      [input, "inherit", "inherit"],
    );
  } finally {
    closeSync(input);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
