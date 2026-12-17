import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  homeUsage,
  insightsSettings,
  ownUsagePage,
  tasksMembersRefused,
  tasksPage,
} from "../src/journeys/fork-insights-web.ts";
import { openAppTab, openSignedIn } from "./support/hosted.ts";
import { shareApp } from "./support/hosted-notebook.ts";
import { agentCalls, createProfiles, secretPassword } from "./support/fork-insights.ts";

const orgPath = (organization: string | undefined, rest: string) =>
  `/org/${organization ?? ""}${rest}`;

for (const declaration of [tasksMembersRefused.selfHost, tasksMembersRefused.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openSignedIn(web, member, orgPath(member.organization?.slug, "/tasks"));
      yield* web.act("see Tasks answer", (page) =>
        page.getByRole("heading", { name: "Tasks", level: 1 }).waitFor(),
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("Only organization owners and admins can view tasks");
      expect(refused).not.toContain('table "Tasks"');
    }),
  );

for (const declaration of [tasksPage.selfHost, tasksPage.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* createProfiles(hosted);
      yield* agentCalls(hosted, { topics: ["plants", "tea"], taskId: "TICKET-7" });
      yield* agentCalls(hosted, { topics: ["books"] });
      yield* openSignedIn(web, hosted, orgPath(hosted.organization?.slug, "/tasks"));
      yield* web.act("see the tasks", (page) =>
        page.getByRole("table", { name: "Tasks" }).getByRole("rowheader").first().waitFor(),
      );
      const listed = yield* web.checkpoint("listed");
      expect(listed).toContain('button "TICKET-7"');
      const session = yield* web.checkpoint("session");
      expect(session).toContain("Session without a task ID");
      yield* web.act("open TICKET-7", (page) =>
        page.getByRole("button", { name: "TICKET-7" }).click(),
      );
      yield* web.act("see the task's calls", (page) =>
        page.getByRole("table", { name: "Calls in order" }).waitFor(),
      );
      const detail = yield* web.checkpoint("detail");
      expect(detail).toContain('table "Calls in order"');
      expect(detail.match(/cell "lookup"/gu)?.length).toBe(2);
      yield* web.act("open the first call's details", async (page) => {
        await page.getByRole("button", { name: "Details" }).first().click();
        await page.getByText("Arguments (masked)").waitFor();
      });
      const masked = yield* web.checkpoint("masked");
      expect(masked).toContain("[masked]");
      expect(masked).toContain("plants");
      expect(masked).not.toContain(secretPassword);
    }),
  );

for (const declaration of [homeUsage.selfHost, homeUsage.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, orgPath(hosted.organization?.slug, ""));
      yield* web.act("see Home answer", (page) =>
        page.getByRole("main").getByRole("link", { name: "Connect an agent" }).waitFor(),
      );
      const empty = yield* web.checkpoint("empty");
      expect(empty).toContain("No tool calls yet");
      expect(empty).toContain('link "Connect an agent"');
      yield* createProfiles(hosted);
      yield* agentCalls(hosted, { topics: ["plants", "tea"] });
      yield* web.act("reload Home", (page) => page.reload());
      yield* web.act("see Home answer again", (page) =>
        page
          .getByRole("table", { name: "Most used apps" })
          .or(page.getByRole("main").getByRole("link", { name: "Connect an agent" }))
          .first()
          .waitFor(),
      );
      const overview = yield* web.checkpoint("overview");
      expect(overview).not.toContain("No tool calls yet");
      expect(overview).toContain("Profiles");
      expect(overview).toMatch(/term: Tool calls\n\s*- definition: "2"/u);
      expect(overview).toContain('table "Agents by tool calls"');
    }),
  );

for (const declaration of [ownUsagePage.selfHost, ownUsagePage.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createProfiles(hosted);
      yield* shareApp(hosted, app.id, { kind: "everyone" });
      yield* agentCalls(hosted, { topics: ["plants", "tea", "books"] });
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openAppTab(web, member, { id: app.id, name: "Profiles" }, "Tools");
      yield* web.act("run ping", async (page) => {
        await page.getByRole("button", { name: "ping", exact: true }).click();
        await page.getByRole("button", { name: "Run tool" }).click();
        await page.getByText("pong").first().waitFor();
      });
      yield* openSignedIn(web, member, orgPath(member.organization?.slug, ""));
      yield* web.act("see the member's usage", (page) =>
        page
          .getByRole("table", { name: "Most used apps" })
          .or(page.getByRole("main").getByRole("link", { name: "Connect an agent" }))
          .first()
          .waitFor(),
      );
      const own = yield* web.checkpoint("own");
      expect(own).toContain("These numbers are your own usage.");
      expect(own).not.toContain("No tool calls yet");
      expect(own).toMatch(/term: Tool calls\n\s*- definition: "1"/u);
    }),
  );

const tabPath = (organization: string | undefined) =>
  orgPath(organization, "/settings?tab=task-insights");

for (const declaration of [insightsSettings.selfHost, insightsSettings.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, tabPath(hosted.organization?.slug));
      yield* web.act("see Task insights", (page) =>
        page.getByRole("checkbox", { name: "Record tool arguments" }).waitFor(),
      );
      yield* web.act("stop recording arguments and add names to mask", async (page) => {
        await page.getByRole("checkbox", { name: "Record tool arguments" }).click();
        await page
          .getByRole("textbox", { name: "Extra names to mask" })
          .fill("nickname, Customer ID, nickname");
        await page.getByRole("button", { name: "Save" }).click();
      });
      yield* web.act("see the save finish", (page) =>
        page.locator("button:disabled:not([data-loading])", { hasText: "Save" }).waitFor(),
      );
      const saved = yield* web.checkpoint("saved");
      expect(saved).toContain("status: Saved");
      yield* web.act("reload the tab", (page) => page.reload());
      yield* web.act("see Task insights", (page) =>
        page.getByRole("checkbox", { name: "Record tool arguments" }).waitFor(),
      );
      const reloaded = yield* web.checkpoint("reloaded");
      expect(reloaded).toContain("text: nickname, Customer ID");
      expect(reloaded).toMatch(/checkbox "Record tool arguments"$/mu);
      expect(reloaded).toContain('checkbox "Record tool responses" [checked]');
      const names = Array.from({ length: 51 }, (_, index) => `name-${index + 1}`).join(", ");
      yield* web.act("enter 51 names to mask and save", async (page) => {
        await page.getByRole("textbox", { name: "Extra names to mask" }).fill(names);
        await page.getByRole("button", { name: "Save" }).click();
        await page.getByRole("alert").waitFor();
      });
      yield* web.act("reload the tab", (page) => page.reload());
      yield* web.act("see Task insights", (page) =>
        page.getByRole("checkbox", { name: "Record tool arguments" }).waitFor(),
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("text: nickname, Customer ID");
    }),
  );
