import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { delimiter } from "node:path";

type Variables = Readonly<Record<string, string | undefined>>;

export const joinPaths = (...paths: ReadonlyArray<string | undefined>) =>
  [...new Set(paths.flatMap((path) => path?.split(delimiter) ?? []))]
    .filter((entry) => entry !== "")
    .join(delimiter);

const mark = "__executor_path__";
const waits = { answer: 5_000, afterHanging: 60_000 };

const accountShell = () => {
  try {
    return userInfo().shell ?? undefined;
  } catch {
    return undefined;
  }
};

const askShell = (shell: string, answerWithin: number) =>
  new Promise<{ readonly path: string | undefined; readonly hung: boolean }>((resolve) => {
    const child = spawn(shell, ["-ilc", `printf '%s%s%s' ${mark} "$PATH" ${mark}`], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    let finished = false;
    const finish = (hung: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (child.pid !== undefined && (hung || child.exitCode === null))
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      child.stdout.destroy();
      const parts = output.split(mark);
      resolve({ path: parts.length > 2 ? parts[1] : undefined, hung });
    };
    const timer = setTimeout(() => finish(true), answerWithin);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      output += text;
      if (output.split(mark).length > 2) finish(false);
    });
    child.once("error", () => finish(false));
    child.once("close", () => finish(false));
  });

export const loginPath = (platform: NodeJS.Platform, host: Variables, limits = waits) => {
  let asked: Promise<string | undefined> | undefined;
  let quietUntil = 0;
  const lookup = async () => {
    const shell = host["SHELL"] || accountShell();
    if (!shell) return undefined;
    const answer = await askShell(shell, limits.answer).catch(() => undefined);
    if (answer?.hung) quietUntil = performance.now() + limits.afterHanging;
    return answer?.path || undefined;
  };
  return async () => {
    if (platform === "win32") return undefined;
    if (asked === undefined && performance.now() >= quietUntil)
      asked = lookup().then((found) => {
        if (found === undefined) asked = undefined;
        return found;
      });
    return joinPaths(host["PATH"], await asked) || undefined;
  };
};
