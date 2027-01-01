/** When an open page starts again, and what it keeps until then. */
import { pageBrowser, type Browser } from "./browser.ts";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Response } from "playwright";
import { bundle, openPage } from "./page-browser.ts";

const source = `
import { RegistryProvider, useAtomSet, useAtomValue } from "@effect/atom-react";
import { client } from "apps/page";
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { createRoot } from "react-dom/client";

const Note = Schema.Struct({ id: Schema.Number, text: Schema.String });
class Notes extends HttpApiGroup.make("notes").add(
  HttpApiEndpoint.get("list", "/api/notes", { success: Schema.Array(Note) }),
  HttpApiEndpoint.post("add", "/api/notes", { payload: Schema.Struct({ text: Schema.String }), success: Note }),
) {}
class Api extends HttpApi.make("notes").add(Notes) {}
const notes = client(Api);
const list = notes.query("notes", "list", {});
const add = notes.mutation("notes", "add");

function Page() {
  const current = useAtomValue(list);
  const save = useAtomSet(add);
  const [text, setText] = useState("");
  return (
    <main>
      <input aria-label="Title" />
      <input aria-label="Note" value={text} onChange={(event) => setText(event.target.value)} />
      <button type="button" onClick={() => save({ payload: { text } })}>Add</button>
      {AsyncResult.isFailure(current) && <p role="alert">Not loaded</p>}
      {AsyncResult.isSuccess(current) && <ul>{current.value.map((note) => <li key={note.id}>{note.text}</li>)}</ul>}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<RegistryProvider><Page /></RegistryProvider>);
`;

let browser: Browser;
let built: Awaited<ReturnType<typeof bundle>>;
beforeAll(async () => {
  [browser, built] = await Promise.all([pageBrowser(), bundle(source)]);
}, 120_000);
afterAll(() => browser.close());

let opened: Awaited<ReturnType<typeof openPage>> | undefined;
const open = async () => {
  opened = await openPage(browser, built);
  await opened.page.getByText("Water the plants").waitFor();
  return opened;
};
afterEach(async () => {
  await opened?.close();
  opened = undefined;
});

/** The page has heard every event sent before: it shows a note that was added after them. */
const heard = async ({ page, executor, send }: Awaited<ReturnType<typeof openPage>>) => {
  const text = `Note ${executor.notes.length + 1}`;
  executor.notes = [...executor.notes, { id: executor.notes.length + 1, text }];
  send("change");
  await page.getByText(text).waitFor();
};

/** The page's own question whether its address still needs a sign-in. */
const pageAsked = (response: Response) =>
  new URL(response.url()).pathname === "/" && !response.request().isNavigationRequest();

describe("an open page", () => {
  it("reloads when a new version takes traffic", async () => {
    const { send, reloaded } = await open();
    send("deployed");
    await reloaded();
  });

  it("keeps text the person has not sent, and reloads once it is sent", async () => {
    const shown = await open();
    const { page, send, documents, reloaded, executor } = shown;
    await page.getByLabel("Note").fill("Half-written");
    send("deployed");
    await heard(shown);
    await page.clock.runFor("01:00");
    expect(documents()).toBe(1);
    expect(await page.getByLabel("Note").inputValue()).toBe("Half-written");
    await page.getByRole("button", { name: "Add" }).click();
    await reloaded();
    expect(executor.notes.map((note) => note.text)).toContain("Half-written");
  });

  it("keeps text a successful write did not carry", async () => {
    const shown = await open();
    const { page, send, documents, reloaded } = shown;
    await page.getByLabel("Title").fill("Quick");
    await page.getByLabel("Note").fill("Quick note");
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByRole("listitem").filter({ hasText: "Quick note" }).waitFor();
    send("deployed");
    await heard(shown);
    await page.clock.runFor("01:00");
    expect(documents()).toBe(1);
    expect(await page.getByLabel("Title").inputValue()).toBe("Quick");
    await page.getByLabel("Title").fill("");
    await reloaded();
  });

  it("goes through sign-in again when Executor closes its stream because the sign-in ended", async () => {
    const { cut, reloaded, executor } = await open();
    executor.signedIn = false;
    cut();
    await reloaded();
  });

  it("goes through sign-in again when a read is refused because the sign-in ended", async () => {
    const { send, reloaded, executor } = await open();
    executor.signedIn = false;
    send("change");
    await reloaded();
  });

  it("goes through sign-in again when a write is refused because the sign-in ended", async () => {
    const { page, reloaded, executor } = await open();
    executor.signedIn = false;
    await page.getByRole("button", { name: "Add" }).click();
    await reloaded();
  });

  it("keeps text the person has not sent when their sign-in ended", async () => {
    const { page, documents, reloaded, executor } = await open();
    await page.getByLabel("Note").fill("Half-written");
    executor.signedIn = false;
    const checked = page.waitForResponse(pageAsked);
    await page.getByRole("button", { name: "Add" }).click();
    await checked;
    await page.clock.runFor("01:00");
    expect(documents()).toBe(1);
    expect(await page.getByLabel("Note").inputValue()).toBe("Half-written");
    await page.getByLabel("Note").fill("");
    await reloaded();
  });

  it("does not reload a public page for a visitor who never signed in", async () => {
    const { page, documents, executor } = await open();
    executor.signedIn = false;
    executor.public = true;
    await page.evaluate(() => history.pushState(null, "", "/deeper"));
    const checked = page.waitForResponse(pageAsked);
    await page.getByRole("button", { name: "Add" }).click();
    await checked;
    await page.clock.runFor("01:00");
    expect(documents()).toBe(1);
  });

  it("does not reload when its stream ends and the person is still signed in", async () => {
    const { page, cut, documents, executor } = await open();
    cut();
    executor.notes = [...executor.notes, { id: 2, text: "Call the plumber" }];
    await page.getByText("Call the plumber").waitFor();
    await page.clock.runFor("01:00");
    expect(documents()).toBe(1);
  });

  it("reloads once, then shows the app's own error, when signing in again does not help", async () => {
    const { page, send, documents, reloaded, executor } = await open();
    executor.signedIn = false;
    send("change");
    await reloaded();
    await page.getByRole("alert").waitFor();
    await page.getByRole("button", { name: "Add" }).click();
    await page.clock.runFor("00:30");
    expect(documents()).toBe(2);
    expect(await page.getByRole("alert").innerText()).toBe("Not loaded");
  });

  it("takes no typing once it is leaving, and leaves the focus alone", async () => {
    const { page, send, reloaded, executor } = await open();
    const heard: Array<string> = [];
    page.on("console", (message) => heard.push(message.text()));
    await page.evaluate(() =>
      ["input", "blur"].forEach((name) =>
        document.addEventListener(
          name,
          (event) => console.log(name, (event.target as HTMLInputElement).value),
          true,
        ),
      ),
    );
    await page.getByLabel("Note").focus();
    await page.keyboard.type("a");
    await page.keyboard.press("Backspace");
    let serve = () => {};
    executor.opens = new Promise((resolve) => (serve = resolve));
    send("deployed");
    await reloaded();
    await page.keyboard.type("Too late");
    serve();
    await page.getByText("Water the plants").waitFor();
    expect(heard).toEqual(["input a", "input "]);
  });
});
