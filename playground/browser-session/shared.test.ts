import { packets, viewType } from "../../packages/ui/src/implementation/dashboard/browser-view.ts";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
import { declaredGrant, profileGrant } from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { browserEndpoint } from "../../packages/browser/src/server.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { snapshots } from "../../packages/browser/src/state.ts";

const exerciseSharedViewer = async () => {
  const browser = process.env.EXECUTOR_BROWSE_BIN;
  if (!browser) throw new Error("Set EXECUTOR_BROWSE_BIN");
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-shared-"));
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
    executablePath: browser,
    profileRoot,
    maxContexts: 2,
    tabMs: 60000,
    publicViewer: true,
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
    // external: Until Browse can hide itself, a Mac needs a separate window that some sites require for sign-in.
    expect(viewer.context() === (await page(0)).context()).toBe(process.platform !== "darwin");

    const codecs = ["vp8", "av01.0.13M.08"];
    const stream = await post("stream", { session, rtc: false, pixelRatio: 1, codecs });
    expect(stream.headers.get("content-type")).toBe(viewType);
    const watched = new AbortController();
    const kinds = new Set<number>();
    const chosen = new Set<string>();
    const read = packets((kind, data) => {
      kinds.add(kind);
      const message = kind === 0 ? JSON.parse(new TextDecoder().decode(data)) : {};
      if (message.codec) chosen.add(message.codec);
      if (kind === 1) watched.abort();
    });
    await stream
      .body!.pipeTo(new WritableStream({ write: read }), { signal: watched.signal })
      .catch((error: unknown) => {
        if (!watched.signal.aborted) throw error;
      });
    expect(kinds).toContain(1);
    expect([...chosen]).toEqual(["av01.0.13M.08"]);

    await viewer.evaluate(() => localStorage.setItem("profile-marker", "saved"));
    await viewer.goto("https://example.org/");
    expect(viewer.url()).toBe("https://example.org/");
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
    await rm(profileRoot, { recursive: true, force: true });
  }
};
it.effect("lets a person sign in through other sites while a tool works in another account", () =>
  Effect.promise(exerciseSharedViewer),
);
