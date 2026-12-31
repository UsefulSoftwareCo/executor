const inherited: Readonly<Record<"posix" | "windows", ReadonlyArray<string>>> = {
  posix: [
    "HOME",
    "LOGNAME",
    "PATH",
    "SHELL",
    "TERM",
    "USER",
    "LANG",
    "LC_ALL",
    "TZ",
    "TMPDIR",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "XDG_RUNTIME_DIR",
  ],
  windows: [
    "APPDATA",
    "COMSPEC",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "LOGONSERVER",
    "PATH",
    "PATHEXT",
    "PROCESSOR_ARCHITECTURE",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "USERDOMAIN",
    "USERNAME",
    "USERPROFILE",
    "WINDIR",
  ],
};

const network: ReadonlyArray<string> = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
];

type Variables = Readonly<Record<string, string | undefined>>;

const identityOn = (platform: NodeJS.Platform) => (name: string) =>
  platform === "win32" ? name.toUpperCase() : name;

const proxyWithLogin = (name: string, value: string) =>
  /^(?:https?|all)_proxy$/iu.test(name) && value.includes("@");

const reserved = (name: string) => name.toUpperCase().startsWith("EXECUTOR_");

export const commandVariablesSetting = "EXECUTOR_COMMAND_VARIABLES";

export const parseCommandVariables = (setting: string) => {
  const names = [...new Set(setting.split(/[\s,]+/u).filter((name) => name !== ""))];
  const usable = (name: string) => /^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) && !reserved(name);
  return { allowed: names.filter(usable), ignored: names.filter((name) => !usable(name)) };
};

export const commandEnvironment = (options: {
  readonly platform: NodeJS.Platform;
  readonly host: Variables;
  readonly own: Readonly<Record<string, string>>;
  readonly allowed?: ReadonlyArray<string> | undefined;
}): Record<string, string> => {
  const identity = identityOn(options.platform);
  const listed = new Set(
    [...inherited[options.platform === "win32" ? "windows" : "posix"], ...network].map(identity),
  );
  const allowed = new Set((options.allowed ?? []).map(identity));
  const passes = (name: string, value: string) =>
    !reserved(name) &&
    (allowed.has(identity(name)) || (listed.has(identity(name)) && !proxyWithLogin(name, value)));
  const merged = new Map<string, readonly [string, string]>();
  const put = (name: string, value: string) => {
    const key = identity(name);
    merged.set(key, [merged.get(key)?.[0] ?? name, value]);
  };
  for (const [name, value] of Object.entries(options.host))
    if (value !== undefined && passes(name, value) && !value.startsWith("()")) put(name, value);
  for (const [name, value] of Object.entries(options.own)) put(name, value);
  return Object.fromEntries(merged.values());
};

export const heldBackVariables = (options: {
  readonly platform: NodeJS.Platform;
  readonly host: Variables;
  readonly passed: ReadonlyArray<string>;
  readonly text: string;
}): ReadonlyArray<string> => {
  const identity = identityOn(options.platform);
  const given = new Set(options.passed.map(identity));
  const held = new Set(
    Object.keys(options.host)
      .filter((name) => options.host[name] && !reserved(name))
      .map(identity)
      .filter((name) => !given.has(name)),
  );
  const named = new Map<string, string>();
  for (const name of options.text.match(/[A-Za-z_][A-Za-z0-9_]+/gu) ?? []) {
    const key = identity(name);
    if (held.has(key) && !named.has(key) && (name === key || name.includes("_")))
      named.set(key, name);
  }
  return [...named.values()];
};

export const leftOutProxies = (options: {
  readonly platform: NodeJS.Platform;
  readonly host: Variables;
  readonly passed: ReadonlyArray<string>;
}): ReadonlyArray<string> => {
  const identity = identityOn(options.platform);
  const given = new Set(options.passed.map(identity));
  return Object.entries(options.host).flatMap(([name, value]) =>
    value !== undefined && proxyWithLogin(name, value) && !given.has(identity(name)) ? [name] : [],
  );
};
