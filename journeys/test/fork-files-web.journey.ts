import { expect } from "@effect/vitest";
import { Effect } from "effect";
import type { Page } from "@executor-js/lab";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import {
  deleteNeedsManage,
  filter,
  lifetimeAdminsOnly,
  lifetimeOutOfRange,
  lifetimeSaved,
  list,
  missingFile,
  preview,
  previewStructured,
  remove,
} from "../src/journeys/fork-files-web.ts";
import {
  apiNotes,
  deployKeeper,
  downloadLink,
  fetchPlain,
  fileOf,
  filesOf,
  filesPath,
  keepAs,
  lifetimeSeconds,
  meetingNotes,
  openFiles,
  openOrganizationTab,
  putOverApi,
  quarterlyNotes,
  removeFile,
} from "./support/fork-files-web.ts";
import { openSignedIn } from "./support/hosted.ts";
import { shareApp } from "./support/hosted-notebook.ts";

const sevenDays = 7 * 24 * 60 * 60;

const keeper = (hosted: HostedPerson, name: string) =>
  Effect.gen(function* () {
    const app = yield* deployKeeper(hosted, name);
    return { id: app.id, tool: name.toLowerCase() };
  });

for (const declaration of [list.selfHost, list.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const files = yield* keeper(hosted, "Files");
      const notes = yield* keeper(hosted, "Notes");
      yield* putOverApi(hosted, apiNotes);
      yield* keepAs(hosted, files.tool, quarterlyNotes);
      yield* keepAs(hosted, notes.tool, meetingNotes);
      yield* openFiles(web, hosted);
      yield* web.act("see all three files", (page) =>
        page
          .getByRole("button", { name: /^Preview / })
          .nth(2)
          .waitFor(),
      );
      const listed = yield* web.checkpoint("listed");
      expect(listed).toContain("Uploaded over API");
      expect(listed).toContain("text/plain");
      const apps = listed.split("\n").filter((line) => /\b(Files|Notes)\b/u.test(line));
      expect(apps.length).toBeGreaterThanOrEqual(2);
      expect(listed.indexOf("Notes")).toBeLessThan(listed.indexOf("Uploaded over API"));
    }),
  );

for (const declaration of [filter.selfHost, filter.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const files = yield* keeper(hosted, "Files");
      const notes = yield* keeper(hosted, "Notes");
      yield* keepAs(hosted, files.tool, quarterlyNotes);
      yield* keepAs(hosted, notes.tool, meetingNotes);
      yield* openFiles(web, hosted);
      yield* web.act("see both files", (page) =>
        page
          .getByRole("button", { name: /^Preview / })
          .nth(1)
          .waitFor(),
      );
      yield* web.act("filter by Notes", async (page) => {
        await page.getByRole("combobox", { name: "Filter by app" }).click();
        await page.getByRole("option", { name: "Notes" }).click();
        await page
          .getByRole("button", { name: /^Preview / })
          .nth(1)
          .waitFor({ state: "detached" });
      });
      const filtered = yield* web.checkpoint("filtered");
      expect(filtered).toContain('combobox "Filter by app"');
      expect(filtered.match(/button "Preview /gu)).toHaveLength(1);
      yield* web.act("choose All apps", async (page) => {
        await page.getByRole("combobox", { name: "Filter by app" }).click();
        await page.getByRole("option", { name: "All apps" }).click();
        await page
          .getByRole("button", { name: /^Preview / })
          .nth(1)
          .waitFor();
      });
      const restored = yield* web.checkpoint("restored");
      expect(restored.match(/button "Preview /gu)).toHaveLength(2);
    }),
  );

for (const declaration of [preview.selfHost, preview.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* keeper(hosted, "Files");
      yield* keepAs(hosted, app.tool, quarterlyNotes);
      const stored = yield* fileOf(hosted, quarterlyNotes);
      yield* openFiles(web, hosted);
      yield* web.act("choose the file", async (page) => {
        await page.getByRole("button", { name: `Preview ${stored.id}` }).click();
        await page
          .getByRole("dialog")
          .getByText("The files an app keeps are named by handle.")
          .first()
          .waitFor();
      });
      const previewed = yield* web.checkpoint("previewed");
      expect(previewed).toContain("Quarterly notes");
      expect(previewed).toContain("Download");
      expect(previewed).toContain("executor-file://<organization>/<id:1>");
    }),
  );

const jsonConfig = '{"name":"executor","id":12345678901234567890,"tags":["a","b"]}';
const yamlConfig = "name: executor\nreplicas: 3\n";
const tomlConfig = '[server]\nname = "executor"\nport = 4312\n';

for (const declaration of [previewStructured.selfHost, previewStructured.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* putOverApi(hosted, jsonConfig, "application/json");
      yield* putOverApi(hosted, yamlConfig, "application/yaml");
      yield* putOverApi(hosted, tomlConfig, "application/toml");
      const show = (text: string, lines: number) =>
        Effect.gen(function* () {
          const stored = yield* fileOf(hosted, text);
          yield* web.act("choose the file and see its highlighted text", async (page) => {
            await page.getByRole("button", { name: `Preview ${stored.id}` }).click();
            const preview = page.getByRole("dialog");
            await preview.getByText(`${lines} lines`).waitFor();
            await preview
              .getByRole("region", { name: "File text" })
              .locator("[style*='--shiki-dark']")
              .first()
              .waitFor();
          });
        });
      const close = web.act("close the preview", async (page) => {
        await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      });
      yield* openFiles(web, hosted);
      yield* show(jsonConfig, 8);
      const formatted = yield* web.checkpoint("json-formatted");
      expect(formatted).toContain("12345678901234567890");
      expect(formatted).not.toContain(jsonConfig);
      yield* web.act("choose Raw", async (page) => {
        await page.getByRole("radio", { name: "Raw" }).click();
        await page.getByRole("dialog").getByText("1 line", { exact: true }).waitFor();
        expect(await page.getByRole("region", { name: "File text" }).textContent()).toContain(
          jsonConfig,
        );
      });
      yield* web.checkpoint("json-raw");
      yield* close;
      yield* show(yamlConfig, 2);
      expect(yield* web.checkpoint("yaml")).toContain("replicas: 3");
      yield* close;
      yield* show(tomlConfig, 3);
      expect(yield* web.checkpoint("toml")).toContain("port = 4312");
    }),
  );

for (const declaration of [remove.selfHost, remove.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* keeper(hosted, "Files");
      yield* keepAs(hosted, app.tool, quarterlyNotes);
      yield* keepAs(hosted, app.tool, meetingNotes);
      const doomed = yield* fileOf(hosted, quarterlyNotes);
      const kept = yield* fileOf(hosted, meetingNotes);
      const link = yield* downloadLink(hosted, doomed.id);
      expect((yield* fetchPlain(link)).status).toBe(200);
      yield* openFiles(web, hosted);
      yield* web.act("choose Delete on the first file", async (page) => {
        await page.getByRole("button", { name: `Delete ${doomed.id}` }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Delete file" }).waitFor();
      });
      yield* web.checkpoint("confirm");
      yield* web.act("confirm Delete file", async (page) => {
        await page.getByRole("dialog").getByRole("button", { name: "Delete file" }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      });
      yield* web.act("reload the Files page", (page) => page.reload());
      yield* web.act("see the other file", (page) =>
        page.getByRole("button", { name: `Preview ${kept.id}` }).waitFor(),
      );
      const deleted = yield* web.checkpoint("deleted");
      expect(deleted).not.toContain(`Preview ${doomed.id}`);
      expect((yield* filesOf(hosted)).map((file) => file.id)).toEqual([kept.id]);
      expect((yield* fetchPlain(link)).status).not.toBe(200);
    }),
  );

for (const declaration of [deleteNeedsManage.selfHost, deleteNeedsManage.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* keeper(hosted, "Files");
      yield* shareApp(hosted, app.id, { kind: "everyone" });
      yield* keepAs(hosted, app.tool, quarterlyNotes);
      const stored = yield* fileOf(hosted, quarterlyNotes);
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openFiles(web, member);
      yield* web.act("see the file", (page) =>
        page.getByRole("button", { name: `Preview ${stored.id}` }).waitFor(),
      );
      const shown = yield* web.checkpoint("no-delete");
      expect(shown).toContain('button "Download <id:1>"');
      expect(shown).not.toContain("Delete");
      expect((yield* filesOf(hosted)).map((file) => file.id)).toEqual([stored.id]);
    }),
  );

const noLongerAvailable = (page: Page) =>
  page
    .getByText("This file is no longer available or you don't have access to it.")
    .or(page.getByRole("dialog"))
    .first()
    .waitFor();

for (const declaration of [missingFile.selfHost, missingFile.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* keeper(hosted, "Files");
      yield* keepAs(hosted, app.tool, quarterlyNotes);
      yield* keepAs(hosted, app.tool, meetingNotes);
      const removed = yield* fileOf(hosted, quarterlyNotes);
      const private_ = yield* fileOf(hosted, meetingNotes);
      yield* removeFile(hosted, removed.id);
      yield* openSignedIn(web, hosted, `${filesPath(hosted)}?file=${removed.id}`);
      yield* web.act("see the answer for the removed file", noLongerAvailable);
      const gone = yield* web.checkpoint("removed");
      expect(gone).not.toContain("Quarterly notes");
      expect(gone).not.toContain("Executor URI");
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openSignedIn(web, member, `${filesPath(member)}?file=${private_.id}`);
      yield* web.act("see the answer for the file the member cannot reach", noLongerAvailable);
      const unreachable = yield* web.checkpoint("unreachable");
      expect(unreachable).not.toContain("Meeting notes");
      expect(unreachable).not.toContain("Executor URI");
    }),
  );

const lifetimeInput = (page: Page) => page.getByRole("spinbutton", { name: "File lifetime" });
const lifetimeUnit = (page: Page) => page.getByRole("combobox", { name: "File lifetime unit" });

for (const declaration of [lifetimeAdminsOnly.selfHost, lifetimeAdminsOnly.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openOrganizationTab(web, member, "files");
      yield* web.act("see the file lifetime", (page) => lifetimeInput(page).waitFor());
      const disabled = yield* web.checkpoint("disabled");
      expect(disabled).toContain('spinbutton "File lifetime"');
      expect(disabled).toContain("[disabled]");
      expect(yield* lifetimeSeconds(hosted)).toBe(sevenDays);
    }),
  );

for (const declaration of [lifetimeOutOfRange.selfHost, lifetimeOutOfRange.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openOrganizationTab(web, hosted, "files");
      yield* web.act("see the file lifetime", (page) => lifetimeInput(page).waitFor());
      yield* web.act("enter 366 days", (page) => lifetimeInput(page).fill("366"));
      const tooLong = yield* web.checkpoint("too-long");
      expect(tooLong).toContain('button "Save" [disabled]');
      yield* web.act("choose hours and enter 0.5", async (page) => {
        await lifetimeUnit(page).click();
        await page.getByRole("option", { name: "Hours" }).click();
        await lifetimeInput(page).fill("0.5");
      });
      const tooShort = yield* web.checkpoint("too-short");
      expect(tooShort).toContain('button "Save" [disabled]');
      yield* web.act("reload", (page) => page.reload());
      yield* web.act("see the file lifetime", (page) => lifetimeInput(page).waitFor());
      const unchanged = yield* web.checkpoint("unchanged");
      expect(unchanged).toContain('spinbutton "File lifetime": "7"');
      expect(yield* lifetimeSeconds(hosted)).toBe(sevenDays);
    }),
  );

for (const declaration of [lifetimeSaved.selfHost, lifetimeSaved.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openOrganizationTab(web, hosted, "files");
      yield* web.act("see the file lifetime", (page) => lifetimeInput(page).waitFor());
      yield* web.act("choose 36 hours and save", async (page) => {
        await lifetimeUnit(page).click();
        await page.getByRole("option", { name: "Hours" }).click();
        await lifetimeInput(page).fill("36");
        await page.getByRole("button", { name: "Save" }).click();
      });
      yield* web.act("see the save finish", (page) =>
        page.locator("button:disabled:not([data-loading])", { hasText: "Save" }).waitFor(),
      );
      const saved = yield* web.checkpoint("saved");
      expect(saved).toContain("status: Saved");
      expect(yield* lifetimeSeconds(hosted)).toBe(36 * 60 * 60);
      yield* web.act("reload", (page) => page.reload());
      yield* web.act("see the file lifetime", (page) => lifetimeInput(page).waitFor());
      const reloaded = yield* web.checkpoint("reloaded");
      expect(reloaded).toContain('spinbutton "File lifetime": "36"');
      expect(reloaded).toContain('combobox "File lifetime unit": Hours');
    }),
  );
