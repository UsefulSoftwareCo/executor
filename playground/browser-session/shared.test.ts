import {
  packets,
  videoType,
} from "../../packages/ui/src/implementation/dashboard/browser-video.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
import { declaredGrant, profileGrant, publicSignIn } from "../../packages/browser/src/policy.ts";
import { startProxy } from "../../packages/browser/src/proxy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { browserEndpoint } from "../../packages/browser/src/server.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { snapshots } from "../../packages/browser/src/state.ts";

const patched = process.env.BROWSER_PARTITION_PROXIES === "1";

// external: Published Browse builds lack Storage.checkpointExecutorBucket. IndexedDB checkpoints need the patched build.
vi.mock("../../packages/browser/src/checkpoint.ts", async (load) => {
  const actual = await load<typeof import("../../packages/browser/src/checkpoint.ts")>();
  if (process.env.BROWSER_PARTITION_PROXIES === "1") return actual;
  const emptyBucket = { checkpointId: randomUUID(), identifier: "", populated: false };
  const checkpoint: typeof actual.checkpoint = (driver, member) =>
    actual.checkpoint(
      {
        ...driver,
        page: async (contextId) => {
          const page = await driver.page(contextId);
          vi.spyOn(page.context(), "newCDPSession").mockResolvedValueOnce({
            send: async () => emptyBucket,
          } as never);
          return page;
        },
      },
      member,
    );
  return { ...actual, checkpoint };
});

const dial = async (port: number, host: string) => {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => socket.destroy());
  socket.write("CONNECT " + host + ":443 HTTP/1.1\r\nHost: " + host + ":443\r\n\r\n");
  const head = await new Promise<Buffer | undefined>((resolve) => {
    socket.once("data", resolve);
    socket.once("close", () => resolve(undefined));
  });
  return { socket, head };
};

// external: Published Browse builds ignore --executor-partition-proxies. This stand-in offers each request to every partition's proxy, so it proves routing and access but not isolation between partitions.
const standIn = async (root: string, browser: string) => {
  const table = join(root, "partitions");
  const router = createServer();
  router.on("connect", async (request, socket) => {
    socket.on("error", () => socket.destroy());
    const host = String(request.url).replace(/:443$/u, "");
    for (const entry of (await readFile(table, "utf8")).split(",")) {
      const { socket: upstream, head } = await dial(Number(entry.split(":")[1]), host);
      if (!head) continue;
      upstream.once("close", () => socket.destroy());
      socket.once("close", () => upstream.destroy());
      socket.write(head);
      upstream.pipe(socket).pipe(upstream);
      return;
    }
    socket.destroy();
  });
  router.listen(0, "127.0.0.1");
  await once(router, "listening");
  const address = router.address();
  if (!address || typeof address === "string") throw new Error("Missing router");
  const executablePath = join(root, "browse");
  await writeFile(
    executablePath,
    `#!/bin/bash
args=()
for arg; do
  case "$arg" in
    --executor-partition-proxies=*) printf %s "\${arg#*=}" > '${table}' ;;
    --proxy-server=*) args+=("--proxy-server=http://127.0.0.1:${address.port}") ;;
    *) args+=("$arg") ;;
  esac
done
exec '${browser}' "\${args[@]}"
`,
  );
  await chmod(executablePath, 0o700);
  return {
    executablePath,
    close: () => {
      router.close();
      router.closeAllConnections();
    },
  };
};

it.live("closes open connections when a profile loses access to a site", () =>
  Effect.promise(async () => {
    const proxy = await startProxy([]);
    try {
      expect((await dial(proxy.port, "example.org")).head).toBeUndefined();
      proxy.allow(publicSignIn);
      const kept = await dial(proxy.port, "example.com");
      const cut = await dial(proxy.port, "example.org");
      expect(kept.head?.toString()).toContain("200");
      expect(cut.head?.toString()).toContain("200");
      const closed = once(cut.socket, "close");
      proxy.allow(["https://example.com"]);
      await closed;
      expect(kept.socket.destroyed).toBe(false);
      expect((await dial(proxy.port, "example.org")).head).toBeUndefined();
      kept.socket.destroy();
    } finally {
      proxy.close();
    }
  }),
);

const exerciseSharedViewer = async () => {
  const browser = process.env.EXECUTOR_BROWSE_BIN;
  if (!browser) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-shared-"));
  const routed = patched
    ? { executablePath: browser, close: () => {} }
    : await standIn(profileRoot, browser);
  const tenant = {
    organization: "local",
    snapshotKey: randomBytes(32).toString("hex"),
    resources: [
      { app: "app_shared", url: "https://example.net/", hosts: ["https://*.example.edu"] },
    ],
  };
  const grant = (site: string, account: string) =>
    profileGrant(declaredGrant(tenant, "app_shared", site), account)!;
  const working = grant("https://example.com/", "acc_working");
  const signing = grant("https://example.net/", "acc_signing");
  const options = {
    organization: tenant.organization,
    executablePath: routed.executablePath,
    profileRoot,
    maxContexts: 2,
    tabMs: 60000,
    publicViewer: true,
    partitionProxies: true,
  };
  const runtime = createRuntime(options);
  const pages = vi.spyOn(runtime, "page");
  const pool = sessions(
    runtime,
    snapshots(join(profileRoot, "state"), tenant.snapshotKey),
    options,
  );
  const secret = randomBytes(32).toString("hex");
  const server = browserEndpoint(
    secret,
    () => ({ tenant, pool, hostOrganization: tenant.organization }),
    () => pool.close(),
  );
  const scope = { identity: "managed", target: "headless" };
  const open = (target: typeof working, url = target.url) =>
    pool.invoke(target, "browser_open_tab", { ...scope, url });
  const page = async (index: number) => pages.mock.results[index]!.value;
  const reaches = async (index: number, url: string) =>
    (await page(index)).evaluate(
      (address: string) =>
        fetch(address, { mode: "no-cors" }).then(
          () => true,
          () => false,
        ),
      url,
    );
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const post = async (action: string, args: object = {}) => {
      const response = await fetch("http://127.0.0.1:" + address.port + "/viewer", {
        method: "POST",
        signal: AbortSignal.timeout(20000),
        headers: {
          "x-executor-browser-secret": secret,
          "x-executor-organization": tenant.organization,
          "x-executor-app-id": "app_shared",
          "x-executor-browser-site": signing.url,
          "x-executor-browser-profile": "acc_signing",
          "x-executor-viewer-owner": "1".repeat(64),
          "x-executor-viewer-action": action,
        },
        body: JSON.stringify({ width: 640, height: 480, ...args }),
      });
      expect(response.status).toBe(200);
      return response;
    };

    await open(working);
    const { session, publicSignIn: signIn } = await (await post("open")).json();
    expect(signIn).toBe(true);
    const viewer = await page(1);
    expect(viewer.context()).toBe((await page(0)).context());

    const stream = await post("stream", { session, rtc: false, pixelRatio: 1, codecs: ["vp8"] });
    expect(stream.headers.get("content-type")).toBe(videoType);
    const watched = new AbortController();
    const kinds = new Set<number>();
    const read = packets((kind) => {
      kinds.add(kind);
      if (kind === 1) watched.abort();
    });
    await stream
      .body!.pipeTo(new WritableStream({ write: read }), { signal: watched.signal })
      .catch((error: unknown) => {
        if (!watched.signal.aborted) throw error;
      });
    expect(kinds).toContain(1);

    await viewer.evaluate(() => localStorage.setItem("profile-marker", "saved"));
    await viewer.goto("https://example.org/");
    expect(await (await post("frame", { session })).json()).toMatchObject({
      url: "https://example.org",
    });
    expect(await reaches(0, "https://example.org/")).toBe(false);
    expect(await (await post("close", { session })).json()).toMatchObject({ saved: true });

    await expect(open(signing, "https://example.org/")).rejects.toThrow("Denied");
    await open(signing);
    const agent = await page(2);
    expect(agent.context()).toBe((await page(0)).context());
    expect(await agent.evaluate(() => localStorage.getItem("profile-marker"))).toBe("saved");
    expect(await reaches(2, "https://example.org/")).toBe(false);
    expect(await reaches(2, "https://example.net/")).toBe(true);
  } finally {
    server.close();
    server.closeAllConnections();
    await pool.close();
    routed.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
};
it.effect("lets a person sign in through other sites in a browser that a tool started", () =>
  Effect.promise(exerciseSharedViewer),
);
