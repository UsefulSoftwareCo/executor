import { spawnSync } from "child_process";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join, sep } from "path";

const label = "sh.executor.daemon";
const npmExecutable =
  /[\\/](?:node_modules[\\/]executor-(?:darwin|linux|windows)-(?:x64|arm64)(?:-musl)?|executor@[^\\/]+[\\/]node_modules[\\/]executor)[\\/]bin[\\/]executor(?:\.exe)?$/;

const replaceEach = (value, pairs) =>
  pairs.reduce((text, [from, to]) => text.split(from).join(to), value);
const xml = [
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&apos;"],
];
const xmlEscape = (value) => replaceEach(value, xml);
const xmlUnescape = (value) =>
  replaceEach(
    value,
    xml
      .slice()
      .reverse()
      .map(([from, to]) => [to, from]),
  );

const systemdQuote = (value) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(value)
    ? value
    : '"' +
      replaceEach(value, [
        ["\\", "\\\\"],
        ['"', '\\"'],
      ]) +
      '"';
const systemdUnquote = (value) => (value.startsWith('"') ? JSON.parse(value) : value);

const same = (value) => value;

const definitions = {
  darwin: {
    program: /(<key>ProgramArguments<\/key>\s*<array>\s*<string>)([^<]*)(<\/string>)/,
    read: xmlUnescape,
    write: xmlEscape,
  },
  linux: {
    program: /^(ExecStart=)("(?:[^"\\]|\\.)*"|\S+)()/m,
    read: systemdUnquote,
    write: systemdQuote,
  },
  win32: { program: /^(")([^"]+)(" daemon run )/m, read: same, write: same },
};

export const movedRegistration = (platform, text, executable, launcherRoot, exists) => {
  const { program, read, write } = definitions[platform];
  const found = program.exec(text);
  if (found === null) return undefined;
  const current = read(found[2]);
  if (current === executable) return undefined;
  const removedByNpm = npmExecutable.test(current) && !exists(current);
  if (!removedByNpm && !current.startsWith(launcherRoot)) return undefined;
  return text.replace(found[0], () => found[1] + write(executable) + found[3]);
};

const succeeded = (command, args, options) =>
  spawnSync(command, args, Object.assign({ stdio: "ignore" }, options)).status === 0;

const startLaunchAgent = (file) => {
  const domain = "gui/" + process.getuid();
  const service = domain + "/" + label;
  const loaded = spawnSync("launchctl", ["print", service], { encoding: "utf8" });
  if (loaded.status === 0) {
    const field = (name) =>
      (new RegExp("^\\t" + name + " = (.*)$", "m").exec(loaded.stdout) || [])[1];
    if (field("path") !== file) return false;
    if (field("pid") !== undefined) return true;
    spawnSync("launchctl", ["bootout", service], { stdio: "ignore" });
  }
  return succeeded("launchctl", ["bootstrap", domain, file]);
};

const startUnit = (file) => {
  const env = Object.assign({}, process.env, {
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || "/run/user/" + process.getuid(),
  });
  const unit = label + ".service";
  const shown = spawnSync(
    "systemctl",
    ["--user", "show", unit, "--property=FragmentPath,ActiveState"],
    { encoding: "utf8", env },
  );
  if (shown.status !== 0) return false;
  const lines = shown.stdout.split("\n");
  if (!lines.includes("FragmentPath=" + file)) return false;
  return (
    succeeded("systemctl", ["--user", "daemon-reload"], { env }) &&
    (lines.includes("ActiveState=active") ||
      succeeded("systemctl", ["--user", "restart", unit], { env }))
  );
};

const startTask = (file) => {
  const task = spawnSync("schtasks.exe", ["/query", "/tn", "ExecutorDaemon", "/xml"], {
    encoding: "utf8",
  });
  const control = dirname(file).toLowerCase();
  return (
    task.status === 0 &&
    xmlUnescape(task.stdout).toLowerCase().includes(control) &&
    succeeded("schtasks.exe", ["/run", "/tn", "ExecutorDaemon"])
  );
};

const registrations = {
  darwin: () => [join(homedir(), "Library", "LaunchAgents", label + ".plist"), startLaunchAgent],
  linux: () => [join(homedir(), ".config", "systemd", "user", label + ".service"), startUnit],
  win32: (dataDirectory) => [join(dataDirectory, "server-control", "run-daemon.cmd"), startTask],
};

export const moveService = (executable, root, dataDirectory, setUpAgain) => {
  const registration = registrations[process.platform];
  if (registration === undefined) return;
  const [file, start] = registration(dataDirectory);
  if (!existsSync(file)) return;
  const text = readFileSync(file, "utf8");
  const moved = movedRegistration(process.platform, text, executable, root + sep, existsSync);
  if (moved === undefined) return;
  writeFileSync(file, moved);
  console.error("Executor 1's background service now starts " + executable + ".");
  if (!start(file))
    console.error(
      "It could not be started just now. It starts when you next sign in, or run: " + setUpAgain,
    );
};
