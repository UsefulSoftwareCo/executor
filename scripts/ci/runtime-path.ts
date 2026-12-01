import { appendFileSync, existsSync, mkdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

const onPath = (name: string) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .filter((directory) => directory !== "")
    .map((directory) => join(directory, name))
    .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());

const needed =
  process.platform === "win32"
    ? []
    : process.platform === "linux"
      ? ["bun", "systemd-run", "systemctl"]
      : ["bun"];

const tools = join(process.env.RUNNER_TEMP ?? dirname(process.execPath), "runtime-tools");
rmSync(tools, { recursive: true, force: true });
mkdirSync(tools, { recursive: true });
for (const name of needed) {
  const found = onPath(name);
  if (found === undefined) {
    console.error(
      `${name} is not on this runner's PATH, so the installed runtime under test could not be given it.`,
    );
    process.exit(1);
  }
  symlinkSync(found, join(tools, name));
}

const runtimePath = [dirname(process.execPath), ...(needed.length === 0 ? [] : [tools])].join(
  delimiter,
);
const environment = process.env.GITHUB_ENV;
if (environment === undefined) console.log(runtimePath);
else appendFileSync(environment, `EXECUTOR_E2E_RUNTIME_PATH=${runtimePath}\n`);
