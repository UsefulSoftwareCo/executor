import { expect, it } from "@effect/vitest";
// oxlint-disable-next-line executor/no-vitest-import -- boundary: vi.mock/vi.hoisted must come from vitest itself for mock hoisting to resolve
import { vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn(), setQuickJSModule: vi.fn() }));

vi.mock("quickjs-emscripten-core", () => ({
  newQuickJSWASMModuleFromVariant: mocks.load,
  newVariant: vi.fn(),
}));
vi.mock("@jitl/quickjs-wasmfile-release-sync", () => ({ default: {} }));
vi.mock("./quickjs-engine.wasm", () => ({ default: {} }));
vi.mock("@executor-js/runtime-quickjs", () => ({ setQuickJSModule: mocks.setQuickJSModule }));

const { preloadQuickJs } = await import("./quickjs");

it("loads the engine when the request that began loading it ended, then keeps it", async () => {
  const engine = {};
  mocks.load.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(engine);

  void preloadQuickJs();
  await preloadQuickJs();
  await preloadQuickJs();

  expect(mocks.setQuickJSModule).toHaveBeenCalledExactlyOnceWith(engine);
  expect(mocks.load).toHaveBeenCalledTimes(2);
}, 2_000);
