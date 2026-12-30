import { beforeEach, describe, expect, it } from "@effect/vitest";
// oxlint-disable-next-line executor/no-vitest-import -- boundary: vi.mock/vi.hoisted must come from vitest itself for mock hoisting to resolve
import { vi } from "vitest";

import type { CloudflareEnv } from "./config";

const mocks = vi.hoisted(() => ({ makeCloudflareApp: vi.fn() }));

vi.mock("./app", () => ({ makeCloudflareApp: mocks.makeCloudflareApp }));
vi.mock("./mcp", () => ({ McpExecutionOwnerDirectoryDO: class {}, McpSessionDO: class {} }));

const env = { ENABLE_DEV_AUTH: "true" } as CloudflareEnv;
const contextWith = (waitUntil: ExecutionContext["waitUntil"]) =>
  Object.assign({} as ExecutionContext, { waitUntil });
const ctx = contextWith(() => {});
const request = (path = "/api/account/me") => new Request(`https://executor.test${path}`);

const builtApp = {
  toWebHandler: () => ({ handler: async () => new Response("ok") }),
  mcpAgentHandler: async () => new Response("mcp"),
};

describe("worker fetch", () => {
  let worker: typeof import("./worker").default;

  beforeEach(async () => {
    mocks.makeCloudflareApp.mockReset();
    vi.resetModules();
    ({ default: worker } = await import("./worker"));
  });

  it("builds the app again after a failed bring-up, then keeps the built app", async () => {
    mocks.makeCloudflareApp
      // oxlint-disable-next-line executor/no-error-constructor -- boundary: D1 rejects with a plain Error
      .mockRejectedValueOnce(new Error("D1_ERROR: Network connection lost."))
      .mockResolvedValue(builtApp);

    await expect(worker.fetch(request(), env, ctx)).rejects.toThrow("D1_ERROR");

    const recovered = await worker.fetch(request(), env, ctx);
    expect(await recovered.text()).toBe("ok");

    await worker.fetch(request(), env, ctx);
    expect(mocks.makeCloudflareApp).toHaveBeenCalledTimes(2);
  });

  it("finishes the start-up when its client disconnects, because the runtime cancels work not passed to waitUntil", async () => {
    const start = Promise.withResolvers<typeof builtApp>();
    const kept: Promise<unknown>[] = [];
    const abandoned = contextWith((work) => {
      kept.push(work);
    });
    mocks.makeCloudflareApp.mockReturnValueOnce(start.promise);

    void worker.fetch(request("/mcp"), env, abandoned);
    if (kept.length > 0) start.resolve(builtApp);

    const served = await worker.fetch(request("/mcp"), env, ctx);
    expect(await served.text()).toBe("mcp");
    await Promise.all(kept);
  }, 2_000);

  it("runs one start-up for overlapping cold requests, because its data migrations must not run twice at once", async () => {
    mocks.makeCloudflareApp.mockResolvedValue(builtApp);

    await Promise.all([
      worker.fetch(request("/mcp"), env, ctx),
      worker.fetch(request("/mcp"), env, ctx),
    ]);

    expect(mocks.makeCloudflareApp).toHaveBeenCalledTimes(1);
  });
});
