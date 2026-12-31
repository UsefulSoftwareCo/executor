/** What `apps/theme.css` gives a page that styles nothing itself, and that the page's own styles win. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pageBrowser, type Browser } from "./browser.ts";

const theme = readFileSync(new URL("../../src/theme.css", import.meta.url), "utf8");

describe("apps/theme.css", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await pageBrowser();
  });
  afterAll(() => browser.close());

  const looks = async (colorScheme: "light" | "dark", own = "") => {
    const page = await browser.newPage({ colorScheme });
    await page.setContent(`<!doctype html><style>${theme}${own}</style><p>Text</p>`);
    return page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const text = getComputedStyle(document.querySelector("p")!);
      return { background: root.backgroundColor, color: text.color, font: text.fontFamily };
    });
  };

  it("sets background, text and font, light and dark", async () => {
    expect(await looks("light")).toMatchObject({
      background: "rgb(255, 255, 255)",
      color: "rgb(17, 17, 17)",
      font: expect.stringContaining("Geist"),
    });
    expect(await looks("dark")).toMatchObject({
      background: "rgb(10, 10, 10)",
      color: "rgb(237, 237, 237)",
    });
  });

  it.each([
    ["a plain rule", `html { background: rgb(1, 2, 3); font-family: Georgia; }`],
    [
      "a layer of a framework",
      `@layer base { html { background: rgb(1, 2, 3); font-family: Georgia; } }`,
    ],
  ])("gives way to %s", async (_, own) => {
    expect(await looks("dark", own)).toMatchObject({
      background: "rgb(1, 2, 3)",
      font: "Georgia",
    });
  });
});
