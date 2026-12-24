import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Option, Schema } from "effect";
import { renewalRelayScript } from "../src/implementation/oauth-renewal-relay.ts";

export type RelayFault = "unreachable" | "stalled" | "cut after sending";
export type KilledAt = "vendor answering" | "answer kept";

const front = `export default {
  async fetch(request, env) {
    const { id, kept, key, request: outgoing } = await request.json();
    const relay = env.RELAY.get(env.RELAY.idFromName(id));
    if (new URL(request.url).pathname === "/reach") {
      await relay.reach();
      return Response.json(null);
    }
    if (new URL(request.url).pathname === "/settle") {
      await relay.settle(kept);
      return Response.json(null);
    }
    const answer = await relay.exchange(Uint8Array.from(key), outgoing);
    return Response.json({ ...answer, body: [...answer.body] });
  }
};`;

const stalling = (write: string | undefined) => {
  if (write === undefined) return renewalRelayScript;
  if (!renewalRelayScript.includes(write)) throw new Error("The relay no longer makes this write.");
  return renewalRelayScript.replace(write, `await new Promise(() => {}); ${write}`);
};

const listening = (server: Server) =>
  new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

const relayListens = Schema.fromJsonString(
  Schema.Struct({ event: Schema.Literal("listen"), socket: Schema.String, port: Schema.Int }),
);
const portOf = (relay: ChildProcess, log: () => string) =>
  new Promise<number>((resolve, reject) => {
    let said = "";
    relay.stdout?.on("data", (part) => {
      said += String(part);
      for (const line of said.split("\n")) {
        const heard = Schema.decodeUnknownOption(relayListens)(line);
        if (Option.isSome(heard)) resolve(heard.value.port);
      }
    });
    relay.once("error", reject);
    relay.once("exit", () => reject(new Error(`The relay stopped before it listened. ${log()}`)));
  });

const until = async (ready: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 600; attempt++) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The renewal never reached the expected step.");
};

const kill = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });

interface Harness {
  readonly requests: ReadonlyArray<string>;
  readonly vendor: string;
  readonly state: {
    holding: boolean;
    held?: () => void;
    answered: boolean;
    passing: boolean;
    fault?: RelayFault | undefined;
    sends: boolean;
  };
  readonly accepted: () => number;
  readonly relayed: () => number;
  readonly relay: (path: string, body: unknown) => Promise<unknown>;
  readonly run: (
    seed: boolean,
    rejections?: number,
  ) => { readonly child: ChildProcess; readonly result: Promise<unknown> };
}

const withRelay = async <A>(
  vendorAnswers: "rotating" | "steady",
  options: {
    readonly lifetime: number;
    readonly padding: number;
    readonly settles: boolean;
    readonly stores?: boolean;
    readonly probes?: boolean;
  },
  use: (harness: Harness) => Promise<A>,
): Promise<A> => {
  const { lifetime, padding, settles } = options;
  const dir = await mkdtemp(join(tmpdir(), "oauth-renewal-"));
  const children = new Set<ChildProcess>();
  let current = 0;
  const requests: Array<string> = [];
  let relayCalls = 0;
  const state: Harness["state"] = { holding: false, answered: false, passing: false, sends: true };
  const vendor = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += String(part)));
    request.on("end", () => {
      const sent = new URLSearchParams(body).get("refresh_token") ?? "";
      requests.push(sent);
      const answer = (reply: ServerResponse) => {
        const accepted = vendorAnswers === "steady" || sent === `refresh-${current}`;
        if (accepted) current++;
        reply.writeHead(accepted ? 200 : 400, { "content-type": "application/json" });
        reply.end(
          JSON.stringify(
            vendorAnswers === "steady"
              ? { access_token: "steady", refresh_token: "refresh-0", token_type: "Bearer" }
              : accepted
                ? {
                    access_token: `access-${current}`,
                    refresh_token: `refresh-${current}`,
                    token_type: "Bearer",
                    expires_in: current === 1 ? lifetime : 3600,
                    padding: "x".repeat(padding),
                  }
                : { error: "invalid_grant" },
          ),
        );
      };
      if (state.holding) state.held = () => answer(response);
      else answer(response);
    });
  });
  const gate = createServer((request, response) => {
    const parts: Array<Buffer> = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      relayCalls++;
      if (!settles && request.url === "/settle") return;
      if (state.fault === "stalled") return;
      if (state.fault === "unreachable") return void response.destroy();
      const controller = new AbortController();
      response.on("close", () => controller.abort());
      void fetch(`http://127.0.0.1:${relayPort}${request.url}`, {
        method: "POST",
        body: Buffer.concat(parts),
        signal: controller.signal,
      })
        .then(async (reply) => {
          const text = await reply.text();
          if (request.url === "/exchange") {
            state.answered = true;
            if (state.fault === "cut after sending") return void response.destroy();
          }
          if (state.passing || request.url === "/reach") response.writeHead(reply.status).end(text);
        })
        .catch(() => undefined);
    });
  });
  let relayPort = 0;
  try {
    await Promise.all([
      listening(vendor),
      listening(gate),
      mkdir(join(dir, "objects")),
      writeFile(
        join(dir, "relay.js"),
        stalling(
          options.probes === false
            ? 'await this.ctx.storage.put("probe"'
            : options.stores === false
              ? "await this.ctx.storage.put(entries"
              : undefined,
        ),
      ),
      writeFile(join(dir, "front.js"), front),
      writeFile(
        join(dir, "config.capnp"),
        `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "front", worker = (
      compatibilityDate = "2026-10-01",
      modules = [(name = "front.js", esModule = embed "front.js")],
      bindings = [(name = "RELAY", durableObjectNamespace = (className = "OAuthRenewals", serviceName = "relay"))],
    )),
    (name = "relay", worker = (
      compatibilityDate = "2026-10-01",
      modules = [(name = "relay.js", esModule = embed "relay.js")],
      durableObjectNamespaces = [(className = "OAuthRenewals", uniqueKey = "renewals", enableSql = true)],
      durableObjectStorage = (localDisk = "objects"),
      globalOutbound = "network",
    )),
    (name = "network", network = (allow = ["private", "public"])),
    (name = "objects", disk = (path = "${join(dir, "objects")}", writable = true)),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "front")],
);`,
      ),
    ]);
    const relay = spawn(
      fileURLToPath(new URL("../../../node_modules/.bin/workerd", import.meta.url)),
      ["serve", "--experimental", "--control-fd=1", join(dir, "config.capnp")],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    children.add(relay);
    let relayLog = "";
    relay.stderr?.on("data", (part) => (relayLog += String(part)));
    relayPort = await portOf(relay, () => relayLog);
    await until(() =>
      fetch(`http://127.0.0.1:${relayPort}/settle`, {
        method: "POST",
        body: JSON.stringify({ id: "ready" }),
      }).then(
        (response) => response.ok,
        () => false,
      ),
    );
    const origin = (server: typeof vendor) =>
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const run: Harness["run"] = (seed, rejections = 0) => {
      const child = spawn(
        process.execPath,
        [
          fileURLToPath(new URL("./renewal-process.ts", import.meta.url)),
          JSON.stringify({
            data: join(dir, "database"),
            vendor: origin(vendor),
            relay: origin(gate),
            seed,
            sends: state.sends,
            rejections,
          }),
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      children.add(child);
      let output = "";
      let errors = "";
      child.stdout.on("data", (part) => (output += String(part)));
      child.stderr.on("data", (part) => (errors += String(part)));
      return {
        child,
        result: new Promise<unknown>((resolve, reject) =>
          child.once("close", () => {
            const line = output.split("\n").find((entry) => entry.startsWith("result:"));
            if (line === undefined) reject(new Error(errors + relayLog));
            else resolve(JSON.parse(line.slice("result:".length)));
          }),
        ),
      };
    };
    return await use({
      requests,
      vendor: origin(vendor),
      state,
      accepted: () => current,
      relayed: () => relayCalls,
      relay: (path, sent) =>
        fetch(`http://127.0.0.1:${relayPort}${path}`, {
          method: "POST",
          body: JSON.stringify(sent),
        }).then((response) => response.json()),
      run,
    });
  } finally {
    await Promise.all([...children].map(kill));
    vendor.closeAllConnections();
    vendor.close();
    gate.closeAllConnections();
    gate.close();
    await rm(dir, { recursive: true, force: true });
  }
};

export const renewThroughCrash = (
  at: KilledAt,
  lifetime: number,
  padding: number,
  sends: boolean,
) =>
  withRelay("rotating", { lifetime, padding, settles: true }, async (harness) => {
    const { requests, run, state } = harness;
    state.holding = at === "vendor answering";
    const first = run(true);
    first.result.catch(() => undefined);
    const reached = async (ready: () => boolean) => {
      await until(() => ready() || first.child.exitCode !== null);
      if (!ready()) await first.result;
    };
    if (at === "vendor answering") {
      await reached(() => state.held !== undefined);
      await kill(first.child);
      await new Promise((resolve) => setTimeout(resolve, 300));
      state.holding = false;
      state.held?.();
      await until(() => harness.accepted() === 1);
      await new Promise((resolve) => setTimeout(resolve, 300));
    } else {
      await reached(() => state.answered);
      await kill(first.child);
    }
    await new Promise((resolve) => setTimeout(resolve, lifetime < 60 ? lifetime * 1000 + 100 : 0));
    state.passing = true;
    state.sends = sends;
    return { result: await run(false).result, requests };
  });

export const renewSteadyTokens = (rejections: number) =>
  withRelay("steady", { lifetime: 0, padding: 0, settles: false }, async (harness) => {
    harness.state.passing = true;
    const result = await harness.run(true, rejections).result;
    return { result, requests: harness.requests.length };
  });

export const settleEarlierAnswer = () =>
  withRelay(
    "steady",
    { lifetime: 0, padding: 0, settles: true },
    async ({ relay, vendor, requests }) => {
      const id = "one-renewal";
      const exchange = () =>
        relay("/exchange", {
          id,
          key: Array.from({ length: 32 }, () => 7),
          request: { url: `${vendor}/token`, method: "POST", headers: [], body: "" },
        }) as Promise<{ readonly kept: string; readonly replayed: boolean }>;
      const earlier = await exchange();
      await relay("/settle", { id, kept: earlier.kept });
      const later = await exchange();
      await relay("/settle", { id, kept: earlier.kept });
      const recovered = await exchange();
      return {
        sent: requests.length,
        replayed: [earlier.replayed, later.replayed, recovered.replayed],
        sameAnswer: recovered.kept === later.kept,
      };
    },
  );

export const renewWithStalledRelayStorage = () =>
  withRelay(
    "rotating",
    { lifetime: 3600, padding: 0, settles: false, stores: false },
    async ({ run, state, requests }) => {
      state.passing = true;
      return { result: await run(true).result, requests };
    },
  );

export const renewWithoutRelay = (fault: "unreachable" | "stalled" | "storage stalled") =>
  withRelay(
    "rotating",
    { lifetime: 3600, padding: 0, settles: true, probes: fault !== "storage stalled" },
    async (harness) => {
      harness.state.passing = true;
      harness.state.fault = fault === "storage stalled" ? undefined : fault;
      const started = performance.now();
      const result = await harness.run(true).result;
      return { result, requests: harness.requests, elapsed: performance.now() - started };
    },
  );

export const renewWithRelayOff = () =>
  withRelay("rotating", { lifetime: 3600, padding: 0, settles: true }, async (harness) => {
    harness.state.passing = true;
    harness.state.sends = false;
    const result = await harness.run(true).result;
    return { result, requests: harness.requests, relayed: harness.relayed() };
  });

export const renewAfterRelayCut = (sends: boolean) =>
  withRelay("rotating", { lifetime: 3600, padding: 0, settles: true }, async (harness) => {
    const { state, run, requests } = harness;
    state.passing = true;
    state.fault = "cut after sending";
    const cut = await run(true).result;
    state.sends = sends;
    state.fault = "unreachable";
    const away = await run(false).result;
    const sentMeanwhile = requests.length;
    state.fault = undefined;
    return { cut, away, sentMeanwhile, back: await run(false).result, requests };
  });

export const killDuringDirectFallback = () =>
  withRelay("steady", { lifetime: 0, padding: 0, settles: true }, async (harness) => {
    const { state, run, requests } = harness;
    state.passing = true;
    state.fault = "unreachable";
    state.holding = true;
    const first = run(true);
    first.result.catch(() => undefined);
    await until(() => state.held !== undefined || first.child.exitCode !== null);
    await kill(first.child);
    state.holding = false;
    return { result: await run(false).result, requests: requests.length };
  });
