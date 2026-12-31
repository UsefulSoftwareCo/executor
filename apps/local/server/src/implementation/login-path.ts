import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { delimiter } from "node:path";

type Variables = Readonly<Record<string, string | undefined>>;

export const joinPaths = (...paths: ReadonlyArray<string | undefined>) =>
  [...new Set(paths.flatMap((path) => path?.split(delimiter) ?? []))]
    .filter((entry) => entry !== "")
    .join(delimiter);

const mark = "__executor_path__";
const shellAnswer = 5_000;

const accountShell = () => {
  try {
    return userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
};

const askShell = (shell: string) =>
  new Promise<string | undefined>((resolve) => {
    const child = spawn(shell, ["-ilc", `printf '%s%s%s' ${mark} "$PATH" ${mark}`], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    const finish = () => {
      clearTimeout(timer);
      if (child.pid !== undefined && child.exitCode === null)
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      child.stdout.destroy();
      resolve(output.split(mark)[1]);
    };
    const timer = setTimeout(finish, shellAnswer);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      output += text;
      if (output.split(mark).length > 2) finish();
    });
    child.once("error", finish);
    child.once("close", finish);
  });

export const loginPath = (platform: NodeJS.Platform, host: Variables) => {
  let asked: Promise<string | undefined> | undefined;
  return () =>
    (asked ??= (async () => {
      if (platform === "win32") return undefined;
      const shell = host["SHELL"] ?? accountShell();
      const found = shell === undefined ? undefined : await askShell(shell);
      return joinPaths(host["PATH"], found) || undefined;
    })());
};
