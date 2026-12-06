import type { Page } from "playwright";

export const copied = (label: string) =>
  [
    `copy with ${label} and read what was copied`,
    async (page: Page) => {
      const button = page.getByRole("button", { name: label }).first();
      await button.click();
      await button.filter({ hasText: /Copied|Copy failed/u }).waitFor();
      return page.evaluate(() => navigator.clipboard.readText());
    },
  ] as const;
