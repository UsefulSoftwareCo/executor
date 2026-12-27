import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { blockedNavigation, createRuntime } from "../../packages/browser/src/runtime.ts";
import { snapshots } from "../../packages/browser/src/state.ts";
import { reaches, workspace } from "./fixtures.ts";

it("keeps a viewer's page open and names the site when navigation is blocked", async () => {
  const { executablePath, profileRoot } = await workspace("blocked");
  const runtime = createRuntime({ executablePath, profileRoot, maxContexts: 1 });
  const store = snapshots(join(profileRoot, "state"), randomBytes(32).toString("hex"));
  const home = "https://example.com/";
  try {
    await runtime.open("a", ["https://example.com"], store);
    const page = await runtime.page("a", { person: true });
    await page.goto(home);
    for (const [target, origin] of [
      ["https://example.org/callback?code=private", "https://example.org"],
      ["http://example.com/plain", "http://example.com"],
    ] as const) {
      const refused = page.waitForEvent("requestfailed");
      await page.evaluate((url) => void location.assign(url), target);
      await refused;
      expect(blockedNavigation(page)).toBe(origin);
      expect(page.url()).toBe(home);
      expect(await page.title()).toBe("Example Domain");
    }
    expect(await reaches(page, "https://example.org/")).toBe(false);
    expect(await reaches(page, "https://user:password@example.org/")).toBe(false);
    await page.goto(home + "?again");
    expect(blockedNavigation(page)).toBe("");
  } finally {
    await runtime.close();
    await rm(profileRoot, { recursive: true, force: true });
  }
});
