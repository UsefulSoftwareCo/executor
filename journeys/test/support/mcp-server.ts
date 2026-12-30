import type { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const openMcpServerForm = (web: Web) =>
  web.act("open Add app, From an MCP server", async (page) => {
    await page.getByRole("button", { name: "Add app" }).click();
    await page.getByRole("menuitem", { name: /From an MCP server/u }).click();
    await page.getByRole("textbox", { name: "MCP server URL" }).waitFor();
  });

export const submitMcpServer = (web: Web, name: string, url: string) =>
  web.act(`add ${name} from its MCP server URL`, async (page) => {
    await page.getByRole("textbox", { name: "App name" }).fill(name);
    await page.getByRole("textbox", { name: "MCP server URL" }).fill(url);
    await page.getByRole("button", { name: "Add app" }).last().click();
    await page
      .getByRole("alert")
      .or(page.getByRole("heading", { level: 1, name: `${name} overview` }))
      .or(page.locator("input:invalid"))
      .first()
      .waitFor();
  });
