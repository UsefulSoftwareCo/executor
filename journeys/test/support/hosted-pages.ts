import type { Page } from "playwright";

export const toolCalls = (page: Page) => page.getByRole("list", { name: "Tool calls" });

export const callRow = (page: Page, tool: string) =>
  toolCalls(page).getByRole("button", { name: new RegExp(`^${tool} `, "u") });

export const unknownTool = "A tool the app does not have";

export const chooseKind = async (page: Page, kind: string) => {
  await page
    .getByRole("button", { name: /^Filter/u })
    .first()
    .click();
  await page.getByRole("menuitem", { name: /^Kind/u }).click();
  await page.getByRole("menuitemradio", { name: kind }).click();
};

export const skillDescription = (page: Page) => page.getByRole("textbox", { name: "Description" });

export const skillSaveFinished = (page: Page) =>
  page
    .getByRole("dialog", { name: "Deploy failed" })
    .or(page.getByRole("status").filter({ hasText: "Saved and deployed." }))
    .or(page.getByRole("button", { name: "Not deployed" }))
    .first()
    .waitFor({ state: "attached" });
