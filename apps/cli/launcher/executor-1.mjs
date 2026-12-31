import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { createRequire } from "module";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { moveService } from "./executor-1-service.mjs";

const require = createRequire(import.meta.url);
const pinned = require("./executor-1.json");

const home = join(homedir(), ".executor");
const dataDirectory = resolve(process.env.EXECUTOR_DATA_DIR || home);
const choiceFile = join(dataDirectory, "executor-major");
const command =
  fileURLToPath(import.meta.url).indexOf("_npx") === -1 ? "executor" : "npx executor@latest";
const keptFolder = (whose) =>
  process.env.EXECUTOR_DATA_DIR
    ? " (keep EXECUTOR_DATA_DIR set to " + dataDirectory + whose + ")"
    : "";
const sameFolder = keptFolder("");
const sameFolderForBoth = keptFolder(" for either command");
const executor1Command = command + " --v1";
const executor2Command = command + " --v2";
const holds = (name) => existsSync(join(dataDirectory, name));

const entries = (directory) => {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
};

const usedExecutor2 = () => {
  if (process.env.EXECUTOR_DATA_DIR) return holds("executor.pglite") || holds("installation.json");
  const second = join(home, "v2");
  return (
    entries(second).some((name) => name !== "launcher") ||
    entries(join(second, "launcher")).some((name) => !name.startsWith("."))
  );
};

const savedMajor = () => {
  try {
    const saved = readFileSync(choiceFile, "utf8").trim();
    return saved === "1" || saved === "2" ? saved : undefined;
  } catch {
    return undefined;
  }
};

const saveMajor = (major) => {
  const staging = choiceFile + "." + process.pid;
  try {
    mkdirSync(dataDirectory, { recursive: true });
    writeFileSync(staging, major + "\n");
    renameSync(staging, choiceFile);
    return true;
  } catch {
    return false;
  }
};

const unsaved = (major) =>
  "This choice could not be saved in " +
  choiceFile +
  ", so it applies to this run only. Set EXECUTOR_MAJOR=" +
  major +
  " to keep it.";

const personIsAsked =
  "Using Executor 2. This computer also has an Executor 1 setup; to use that instead, run: " +
  executor1Command +
  "; to keep Executor 2 and hide this line, run: " +
  executor2Command +
  sameFolderForBoth;

const agentIsAsked =
  "Executor 2 is running on this computer, which also has an Executor 1 setup, and nobody has chosen between them yet. The Executor 1 setup and its data are unchanged, but Executor 2 starts without them, so apps and accounts from Executor 1 can be missing here. Tell the person this the first time a conversation uses Executor or something they expect in it is missing, together with both commands: to go back to Executor 1, run: " +
  executor1Command +
  "; to keep Executor 2 and end this message, run: " +
  executor2Command +
  sameFolderForBoth +
  ". Either one takes effect when this MCP server starts again. The choice is the person's, so never run either command yourself.";

export const chooseMajor = (stable, args) => {
  const asked = process.env.EXECUTOR_MAJOR || "";
  if (asked !== "" && asked !== "1" && asked !== "2") {
    console.error("EXECUTOR_MAJOR must be 1 or 2.");
    process.exit(1);
  }
  const using = "Using Executor " + pinned.version;
  if (!stable) {
    if (asked === "1") console.error(using + ", because EXECUTOR_MAJOR is 1.");
    return { major: asked === "1" ? "1" : "2", args, notice: "" };
  }

  const holdsExecutor1 = holds("data.db") || holds("server-connections.json");
  const flag = args[0] === "--v1" ? "1" : args[0] === "--v2" ? "2" : undefined;
  let major = flag || savedMajor();
  let notice = "";
  if (flag !== undefined) {
    args = args.slice(1);
    if (!saveMajor(flag)) console.error(unsaved(flag));
    else if (flag === "2" && holdsExecutor1)
      console.error(
        "This computer now uses Executor 2. It starts without your Executor 1 setup, which stays as it is. To go back, run: " +
          executor1Command +
          sameFolder,
      );
  } else if (major === undefined && holdsExecutor1) {
    major = usedExecutor2() ? "2" : "1";
    if (major === "1") saveMajor(major);
    else if (asked === "") {
      console.error(personIsAsked);
      notice = agentIsAsked;
    }
  }
  if (flag === undefined && asked !== "") major = asked;
  if (major === "1")
    console.error(
      flag === undefined && asked === "1"
        ? using + ", because EXECUTOR_MAJOR is 1."
        : using +
            ", because this computer is set up with Executor 1. To move to Executor 2, run: " +
            executor2Command +
            sameFolder,
    );
  return { major: major || "2", args, notice };
};

const musl = () => {
  if (process.platform !== "linux") return false;
  if (existsSync("/etc/alpine-release")) return true;
  const ldd = spawnSync("ldd", ["--version"], { encoding: "utf8" });
  return ((ldd.stdout || "") + (ldd.stderr || "")).toLowerCase().indexOf("musl") !== -1;
};

const npmPack = (staging, spec) => {
  const beside = dirname(process.execPath);
  const npm = [
    process.env.npm_execpath || "",
    join(beside, "node_modules", "npm", "bin", "npm-cli.js"),
    join(beside, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ].find((file) => file.endsWith("npm-cli.js") && existsSync(file));
  if (npm === undefined) return false;
  const packed = spawnSync(
    process.execPath,
    [npm, "pack", spec, "--ignore-scripts", "--fetch-retries=0", "--loglevel=error"],
    { cwd: staging, stdio: ["ignore", "ignore", "ignore"] },
  );
  return packed.status === 0;
};

export const executor1Release = () => {
  const setUpAgain =
    command +
    " service install" +
    (process.env.EXECUTOR_MAJOR === "1" ? ", with EXECUTOR_MAJOR=1 set" : "");
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const target = platform + "-" + process.arch + (musl() ? "-musl" : "");
  const version = pinned.version + "-" + target;
  const archive = "executor-" + version + ".tgz";
  const registry = (
    process.env.EXECUTOR_NPM_REGISTRY ||
    process.env.npm_config_registry ||
    "https://registry.npmjs.org"
  ).replace(/\/+$/, "");
  const root = join(home, "v1", "launcher");
  return {
    version: pinned.version,
    target,
    archive,
    url: registry + "/executor/-/" + archive,
    checksum: {
      name: "SHA-512",
      algorithm: "sha512",
      encoding: "base64",
      value: pinned.sha512[target],
    },
    root,
    executable: join("bin", process.platform === "win32" ? "executor.exe" : "executor"),
    mirror: "EXECUTOR_NPM_REGISTRY",
    otherwise: (staging) =>
      !process.env.EXECUTOR_NPM_REGISTRY && npmPack(staging, "executor@" + version),
    unavailable:
      "Your Executor 1 setup in " +
      dataDirectory +
      " is unchanged. Check your connection and try again. EXECUTOR_NPM_REGISTRY names a mirror of npm.",
    environment: { EXECUTOR_DISABLE_UPDATE_CHECK: "1" },
    ready: (executable) => {
      try {
        moveService(executable, root, dataDirectory, setUpAgain);
      } catch (error) {
        console.error(
          "Executor 1's background service could not be updated: " +
            error.message +
            ". Set it up again with: " +
            setUpAgain,
        );
      }
    },
  };
};
