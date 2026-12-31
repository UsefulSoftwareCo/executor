import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Schema } from "effect";
import type { OlderDataFacts } from "../src/contracts/older-data.ts";

const usage = `Usage: node lab/older-data/make.ts --product <local|self-host> --beta <number> --work <empty directory>
  Fills a data folder with a published 2.x beta and saves it as lab/older-data/<product>-beta-<number>.tar.xz.
  It needs the internet, Docker for self-host and Linux x64. See lab/older-data/README.md.
`;
const { values } = parseArgs({
  options: {
    product: { type: "string" },
    beta: { type: "string" },
    work: { type: "string" },
  },
});
const { product, beta, work } = values;
if (
  (product !== "local" && product !== "self-host") ||
  beta === undefined ||
  !/^\d+$/u.test(beta) ||
  work === undefined
) {
  process.stderr.write(usage);
  process.exit(2);
}
const release = `2.0.0-beta.${beta}`;
const directory = resolve(work);
const port = (product === "local" ? 13_000 : 14_000) + Number(beta);
const url = `http://localhost:${port}`;
const person = { email: "person@example.com", password: "a-made-up-password" };
// external: Activity shows 30 days, so a call dated on the day this ran would drop out of a stored
// folder. The earlier call is dated this many days ahead instead: the image makes it with its clock
// ahead, and in Local's own database the date is moved afterwards.
const daysAhead = 3650;
const datedAhead = (started: Date) => {
  const days = (started.getTime() - Date.now()) / 86_400_000;
  if (Math.abs(days - daysAhead) > 1)
    throw new Error(
      `the earlier call is dated ${started.toISOString()}, not ${daysAhead} days ahead: Activity would stop showing it`,
    );
};
const settings = {
  DO_NOT_TRACK: "1",
  EXECUTOR_DISABLE_ANALYTICS: "1",
  EXECUTOR_CATALOG_URL: "off",
  EXECUTOR_NO_UPDATE_CHECK: "1",
  TZ: "UTC",
};
mkdirSync(directory, { recursive: true });

const command = (program: string, args: ReadonlyArray<string>) => {
  const ran = spawnSync(program, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (ran.status !== 0) throw new Error(`${program} ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
};
const compress = (tar: string, archive: string) => {
  const saved = openSync(archive, "w");
  const ran = spawnSync("xz", ["-9e", "--threads=1", "--stdout", tar], {
    stdio: ["ignore", saved, "inherit"],
  });
  closeSync(saved);
  if (ran.status !== 0) throw new Error(`xz could not compress ${tar}`);
};
const say = (text: string) => process.stdout.write(`${product} ${release}: ${text}\n`);
const until = async <A>(what: string, seconds: number, ask: () => Promise<A | undefined>) => {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const answer = await ask().catch(() => undefined);
    if (answer !== undefined) return answer;
    await pause(500);
  }
  throw new Error(`${product} ${release}: ${what} did not happen within ${seconds} s`);
};

// external: the image starts its runtime with a fixed list of settings, so LD_PRELOAD does not reach it;
// the loader reads /etc/ld.so.preload for every program. Debian 12 has the C library the image has.
const buildClock = () => {
  command("docker", [
    "run",
    "--rm",
    "--volume",
    `${import.meta.dirname}:/source:ro`,
    "--volume",
    `${directory}:/out`,
    "debian:bookworm-slim",
    "sh",
    "-c",
    `apt-get update -qq && apt-get install -y -qq --no-install-recommends gcc libc6-dev >/dev/null && gcc -shared -fPIC -O2 -DDAYS_AHEAD=${daysAhead} -o /out/clock.so /source/clock-ahead.c`,
  ]);
  writeFileSync(join(directory, "ld.so.preload"), "/clock.so\n", { mode: 0o644 });
};

interface Running {
  readonly stop: () => Promise<void>;
}
interface Product {
  readonly start: () => Running;
  readonly startAhead: () => Running;
  readonly health: string;
  readonly save: (facts: OlderDataFacts, archive: string) => Promise<void>;
  readonly remove: () => void;
}

const selfHost = (): Product => {
  const name = `executor-older-data-${beta}-${process.pid}`;
  const image = `ghcr.io/usefulsoftwareco/executor-selfhost:${release}`;
  buildClock();
  command("docker", ["volume", "create", name]);
  const run = (mounts: ReadonlyArray<string>): Running => {
    command("docker", [
      "run",
      "--detach",
      "--init",
      "--name",
      name,
      "--publish",
      `127.0.0.1:${port}:4400`,
      "--volume",
      `${name}:/app/data`,
      ...mounts.flatMap((mount) => ["--volume", `${join(directory, mount)}:ro`]),
      ...Object.entries({ ...settings, BETTER_AUTH_URL: url }).flatMap(([key, value]) => [
        "--env",
        `${key}=${value}`,
      ]),
      image,
    ]);
    return {
      stop: async () => {
        command("docker", ["stop", "--time", "60", name]);
        command("docker", ["rm", name]);
      },
    };
  };
  return {
    health: "/health",
    start: () => run([]),
    startAhead: () => run(["clock.so:/clock.so", "ld.so.preload:/etc/ld.so.preload"]),
    save: async (facts, archive) => {
      writeFileSync(join(directory, "facts.json"), `${JSON.stringify(facts, null, 2)}\n`);
      command("docker", [
        "run",
        "--rm",
        "--volume",
        `${name}:/older/data:ro`,
        "--volume",
        `${directory}:/out`,
        "debian:bookworm-slim",
        "sh",
        "-c",
        `cp /out/facts.json /older/facts.json && tar --numeric-owner --sort=name -C /older -cf /out/older.tar facts.json data && chown ${process.getuid?.() ?? 0} /out/older.tar`,
      ]);
      compress(join(directory, "older.tar"), archive);
    },
    remove: () => {
      spawnSync("docker", ["rm", "--force", name]);
      command("docker", ["volume", "rm", name]);
    },
  };
};

const local = (): Product => {
  const cli = join(directory, "cli");
  const home = join(directory, "home");
  const older = join(directory, "older");
  for (const made of [cli, home, join(home, "run"), join(older, "data")])
    mkdirSync(made, { recursive: true, mode: 0o700 });
  const archive = `executor-${release}-linux-x64.tgz`;
  command("curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--location",
    "--output",
    join(directory, archive),
    `https://github.com/UsefulSoftwareCo/executor/releases/download/executor%40${release}/${archive}`,
  ]);
  command("tar", ["-xzf", join(directory, archive), "-C", cli]);
  const start = (): Running => {
    const log = openSync(join(directory, "server.log"), "a");
    const child: ChildProcess = spawn(join(cli, "package", "executor"), ["serve"], {
      cwd: home,
      stdio: ["ignore", log, log],
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        XDG_RUNTIME_DIR: join(home, "run"),
        ...settings,
        EXECUTOR_DATA_DIR: join(older, "data"),
        EXECUTOR_KEY_STORAGE: "file",
        EXECUTOR_PORT: String(port),
      },
    });
    const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    return {
      stop: async () => {
        child.kill("SIGTERM");
        await ended;
      },
    };
  };
  return {
    health: "/",
    start,
    startAhead: start,
    save: async (facts, saved) => {
      const database = await PGlite.create(join(older, "data", "executor.pglite"));
      await database.query(
        `update local_tool_calls set started_at = started_at + interval '${daysAhead} days'`,
      );
      const { rows } = await database.query("select started_at from local_tool_calls");
      await database.close();
      const [call] = Schema.decodeUnknownSync(
        Schema.Tuple([Schema.Struct({ started_at: Schema.Date })]),
      )(rows);
      datedAhead(call.started_at);
      rmSync(join(older, "data", "diagnostics"), { recursive: true, force: true });
      writeFileSync(join(older, "facts.json"), `${JSON.stringify(facts, null, 2)}\n`);
      const tar = join(directory, "older.tar");
      command("tar", [
        "--numeric-owner",
        "--owner=1000",
        "--group=1000",
        "--sort=name",
        "-C",
        older,
        "-cf",
        tar,
        "facts.json",
        "data",
      ]);
      compress(tar, saved);
    },
    remove: () => {
      rmSync(home, { recursive: true, force: true });
    },
  };
};

const jar = new Map<string, string>();
const send = async (
  method: string,
  path: string,
  options: { readonly body?: unknown; readonly key?: string } = {},
): Promise<unknown> => {
  const answer = await fetch(`${url}${path}`, {
    method,
    headers: {
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...(options.key === undefined
        ? { origin: url, cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") }
        : { authorization: `Bearer ${options.key}` }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  for (const cookie of answer.headers.getSetCookie()) {
    const [pair = ""] = cookie.split(";");
    jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
  }
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${method} ${path} answered ${answer.status}: ${text}`);
  return text === "" ? undefined : JSON.parse(text);
};

const ask = async <A>(
  schema: Schema.Codec<A, unknown>,
  ...request: Parameters<typeof send>
): Promise<A> => Schema.decodeUnknownSync(schema)(await send(...request));

const Keys = Schema.Struct({ apiKey: Schema.String });
const CreatedKey = Schema.Struct({ key: Schema.String });
const Identified = Schema.Struct({ id: Schema.String });
const Framework = Schema.Struct({ version: Schema.String });
const Deployed = Schema.Union([Schema.Struct({ app: Identified }), Identified]);
const appOf = (deployed: typeof Deployed.Type) =>
  "app" in deployed ? deployed.app.id : deployed.id;
const Required = Schema.Struct({
  requirements: Schema.Struct({
    accounts: Schema.Struct({ bank: Schema.Struct({ provider: Schema.String }) }),
  }),
});
const Issuer = Schema.Struct({ issuer: Schema.String });
const Services = Schema.Struct({ services: Schema.Array(Issuer) });
const Listed = Schema.Struct({
  id: Schema.String,
  activeVersion: Schema.NullOr(Schema.String),
  copiedFrom: Schema.NullOr(Schema.Struct({ name: Schema.String })),
});

// external: the dashboard asks a logo service about a named host, which the journeys refuse; it asks nothing
// about an address. Nothing listens on this one.
const bank = "http://127.0.0.1:9/";
const ledger = (framework: string) => [
  {
    path: "index.ts",
    content: `import { defineApp, defineProvider, mutation, oauth2, object, ProviderError, query, router, secrets, string } from "apps";

const bank = defineProvider({
  name: "Example bank",
  auth: {
    token: secrets({ label: "Bank token", fields: object({ token: string() }) }),
    oauth: oauth2({
      authorizationUrl: "${bank}authorize",
      tokenUrl: "${bank}token",
      scopes: ["read"],
      clientGuide: "Register a client at the bank.",
    }),
  },
  health: async ({ account }) => {
    if (!String(account.fields.token).startsWith("made-up-"))
      throw new ProviderError({ reason: "unauthorized", status: 401 });
  },
});

const holder = query(
  { description: "Say whose bank account this is", input: object({}) },
  async (ctx) => ({ holder: ctx.user.accounts.bank.fields.token.slice("made-up-".length) }),
);
const note = mutation(
  { description: "Write a line into the ledger", input: object({ line: string() }) },
  async (ctx, { line }) => {
    ctx.sql.exec("INSERT INTO lines (line) VALUES (?)", line);
    return { noted: line };
  },
);
const lines = query({ description: "Read the ledger", input: object({}) }, async (ctx) =>
  ctx.sql.exec("SELECT line FROM lines ORDER BY rowid").toArray(),
);

export default defineApp({ user: { accounts: { bank } } }, { tools: router({ holder, note, lines }) });
`,
  },
  { path: "migrations/0001_lines.sql", content: "CREATE TABLE lines (line TEXT NOT NULL);\n" },
  {
    path: "package.json",
    content: `${JSON.stringify({ name: "ledger", private: true, type: "module", dependencies: { apps: framework } }, null, 2)}\n`,
  },
];
const account = {
  label: "Ada's account",
  method: "token",
  fields: { token: "made-up-ada" },
};

const fillLocal = async () => {
  const { apiKey: key } = Schema.decodeUnknownSync(Schema.fromJsonString(Keys))(
    readFileSync(join(directory, "older", "data", "keys.json"), "utf8"),
  );
  const { version } = await ask(Framework, "GET", "/api/framework/release", { key });
  const app = appOf(
    await ask(Deployed, "POST", "/v1/apps/deploy", {
      key,
      body: { owner: "local", name: "Ledger", files: ledger(version) },
    }),
  );
  const connecting = await ask(
    Schema.Struct({ connection: Schema.String }),
    "POST",
    `/account-connect/api/apps/${app}/accounts/user/bank/connections`,
    { key, body: {} },
  );
  await send("POST", "/v1/account-connections/submit", {
    key,
    body: { connection: connecting.connection, ...account },
  });
  const { provider } = (await ask(Required, "GET", `/v1/apps/${app}`, { key })).requirements
    .accounts.bank;
  const [found] = await ask(
    Schema.NonEmptyArray(Issuer),
    "GET",
    `/v1/oauth-client-issuers?provider=${provider}`,
    { key },
  );
  await send("POST", "/v1/oauth-clients", {
    key,
    body: { owner: "local", issuer: found.issuer, clientId: "made-up-client" },
  });
  return { apiKey: key, calls: undefined };
};

const fillSelfHost = async () => {
  await send("POST", "/api/auth/self-host/setup", {
    body: { name: "Ada Example", organizationName: "Lab", ...person },
  });
  const [organization] = await ask(
    Schema.NonEmptyArray(Identified),
    "GET",
    "/api/auth/organization/list",
  );
  const { key } = await ask(CreatedKey, "POST", "/api/auth/api-key/create", {
    body: { name: "Ada's agent", metadata: { organization: organization.id } },
  });
  const base = `/api/organizations/${organization.id}`;
  await until("the built-in Executor app", 120, async () => {
    const builtIn = (await ask(Schema.Array(Listed), "GET", `${base}/apps`, { key })).find(
      (app) => app.copiedFrom?.name === "executor" && app.activeVersion !== null,
    );
    if (builtIn === undefined) return undefined;
    const links = await ask(
      Schema.Array(Schema.Unknown),
      "GET",
      `${base}/apps/${builtIn.id}/accounts/user`,
      { key },
    );
    return links.length > 0 ? true : undefined;
  });
  const { version } = await ask(Framework, "GET", `${base}/framework/release`, { key });
  const app = appOf(
    await ask(Deployed, "POST", `${base}/apps/deploy`, {
      key,
      body: { name: "Ledger", files: ledger(version) },
    }),
  );
  const connecting = await ask(
    Identified,
    "POST",
    `${base}/apps/${app}/accounts/user/bank/connections`,
    { key, body: {} },
  );
  await send("POST", `${base}/connections/${connecting.id}/submit`, { key, body: account });
  const { services } = await ask(Services, "GET", `${base}/oauth-clients`, { key });
  const service = services.find((entry) => entry.issuer.startsWith(bank));
  if (service === undefined) throw new Error(`no sign-in service at ${bank}`);
  await send("POST", `${base}/oauth-clients`, {
    key,
    body: { issuer: service.issuer, clientId: "made-up-client" },
  });
  return { apiKey: key, calls: `${base}/tool-calls?range=30d` };
};

const callOnce = async (key: string) => {
  const client = new Client({ name: "Ada's agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }) as Parameters<Client["connect"]>[0],
  );
  // external: the first listing of an app's tools can time out on a busy machine and then finishes
  // in the background, so the call waits until the tool is listed. Activity records no descriptions.
  await until("the listing of the app's tools", 120, async () =>
    JSON.stringify(
      await client.callTool({ name: "describe", arguments: { paths: ["tools.ledger.note"] } }),
    ).includes("Write a line into the ledger")
      ? true
      : undefined,
  );
  const called = await client.callTool({
    name: "call",
    arguments: {
      calls: [{ path: "tools.ledger.note", input: { line: `Opened with beta ${beta}` } }],
    },
  });
  await client.close();
  if (!JSON.stringify(called).includes(`Opened with beta ${beta}`) || called.isError === true)
    throw new Error(`the earlier call failed: ${JSON.stringify(called)}`);
};

const LoggedCalls = Schema.Struct({
  items: Schema.Tuple([Schema.Struct({ startedAt: Schema.String })]),
});
const seeCallAhead = async (calls: string, key: string) => {
  const { items } = await until("the earlier call in Activity", 60, () =>
    ask(LoggedCalls, "GET", calls, { key }),
  );
  datedAhead(new Date(items[0].startedAt));
};

const made = product === "local" ? local() : selfHost();
try {
  const up = () =>
    until("the start", 300, async () =>
      (await fetch(`${url}${made.health}`)).ok ? true : undefined,
    );
  let running = made.start();
  try {
    await up();
    say("started, filling it");
    const { apiKey, calls } = await (product === "local" ? fillLocal() : fillSelfHost());
    await running.stop();
    running = made.startAhead();
    await up();
    await callOnce(apiKey);
    if (calls !== undefined) await seeCallAhead(calls, apiKey);
    await running.stop();
    const archive = join(import.meta.dirname, `${product}-beta-${beta}.tar.xz`);
    await made.save({ release, url, apiKey, ...person }, archive);
    say(`saved ${archive}`);
  } catch (error) {
    await running.stop().catch(() => {});
    throw error;
  }
} finally {
  made.remove();
}
