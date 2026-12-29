import { describe, expect, it } from "@effect/vitest";

import { awaitPublished } from "./await-published";

const clock = () => {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
  };
};

describe("awaitPublished", () => {
  it("resolves once every version has become available", async () => {
    const time = clock();
    const readyAt: Record<string, number> = { a: 0, b: 30, c: 70 };
    await awaitPublished(["a", "b", "c"], {
      ...time,
      isAvailable: async (version) => time.now() >= readyAt[version]!,
      timeoutMs: 100,
      intervalMs: 10,
    });
    expect(time.now()).toBe(70);
  });

  it("rejects and names the versions that never became available", async () => {
    await expect(
      awaitPublished(["a", "b", "c"], {
        ...clock(),
        isAvailable: async (version) => version === "a",
        timeoutMs: 50,
        intervalMs: 10,
      }),
    ).rejects.toThrow("available: b, c. The main package was not published");
  });
});
