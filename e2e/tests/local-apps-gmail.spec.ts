import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { gmailSendAcrossHostDeath } from "../support/gmail-send-across-host-death.ts";
import { localAppsHost } from "../support/google-apps.ts";
import {
  FullMessage,
  Message,
  Note,
  Wakes,
  eventually,
  ladder,
  ladderChanges,
  pages,
  recordApprovals,
  theNote,
} from "../support/gmail-ladder.ts";

layer(TestLive, { excludeTestServices: true })("Local Gmail test app", (it) => {
  it.effect(
    scenarios.localAppsGmailSendAcrossHostDeath.title,
    (context) =>
      withCase(
        context,
        gmailSendAcrossHostDeath(localAppsHost, "local-apps-gmail-death").pipe(
          Effect.provide(McpClient.layer),
        ),
      ),
    300_000,
  );
  it.effect(scenarios.localAppsGmailConnect.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const gmail = yield* ladder(yield* localAppsHost("local-apps-gmail"));
        const { agent } = gmail;
        const app = yield* gmail.deployStep(1, "An agent deploys step 1 through MCP alone");
        yield* Effect.addFinalizer(() => agent.removeApp(app).pipe(Effect.orDie));
        const beforeLinking = yield* agent.call(
          "Searching before Gmail is linked",
          app.slug,
          "search_mail",
          { query: "" },
        );
        expect(beforeLinking.execution.toolCalls.map((entry) => entry.outcome)).toEqual([
          "failure",
        ]);
        expect(beforeLinking.execution.value.ok).toBe(false);
        const told = JSON.stringify(beforeLinking.execution.value);
        expect(told).toContain("gmail is not linked for user local.");
        expect(told, "the agent is told the fact and given the link, not what to do").not.toContain(
          "Link it at",
        );
        expect(told).toContain(`/apps/${app.id}`);
        yield* agent.link(gmail.emulator, {
          app: app.id,
          oauthClient: gmail.oauthClient,
          email: gmail.ada.email,
          requirement: "gmail",
          scope: "user",
          label: "Work Gmail",
        });

        const found = yield* gmail.search(app, "Search by sender", "from:grace");
        expect(found.map((message) => message.subject)).toEqual(["Lunch on Friday"]);
        const lunch = found[0]!;
        const read = yield* agent.succeeded(FullMessage)(
          "Read the message",
          app.slug,
          "read_mail",
          { id: lunch.id },
        );
        expect(read.body).toContain("Shall we have lunch on Friday at one?");
        const labelled = yield* agent.succeeded(Message)(
          "Star and archive it",
          app.slug,
          "label_mail",
          { id: lunch.id, add: ["STARRED"], remove: ["INBOX"] },
        );
        expect(labelled.labels).toContain("STARRED");
        expect(labelled.labels).not.toContain("INBOX");
        expect(
          yield* gmail.search(app, "The inbox no longer has it", "in:inbox from:grace"),
        ).toEqual([]);
        yield* agent.succeeded(Schema.Struct({ id: Schema.String }))(
          "Send a reply",
          app.slug,
          "send_mail",
          { to: "grace@example.com", subject: "Re: Lunch on Friday", body: "Yes, one o'clock." },
        );
        const sent = yield* eventually(
          gmail.search(app, "Find the reply among sent mail", "in:sent subject:Re"),
          (rows) => rows.length > 0,
          20,
        );
        expect(sent[0]).toMatchObject({ to: "grace@example.com", subject: "Re: Lunch on Friday" });
        yield* recordApprovals(agent);
        const asked = (yield* agent.approvals).map((entry) => entry.step);
        expect(asked).toEqual(expect.arrayContaining(["Star and archive it", "Send a reply"]));
        expect(asked).not.toContain("Search by sender");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.localAppsGmailHoldNotes.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* localAppsHost("local-apps-gmail-hold-notes"));
          const app = yield* gmail.connect(1, "Step 1: connect my Gmail");
          const held = yield* gmail.holdTwo(app);
          yield* gmail.notesAcrossTheHold(app, held);
          yield* recordApprovals(gmail.agent);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.localAppsGmailLadder.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* localAppsHost("local-apps-gmail-ladder"));
          const changes = yield* ladderChanges;
          yield* gmail.agent.evidence.json(
            "ladder-changes.json",
            changes.map((step) => ({
              ...step,
              changed: step.changed.map(({ diff: _diff, ...rest }) => rest),
            })),
          );
          for (const step of changes) {
            yield* gmail.agent.evidence.json(
              `ladder-diff-step-${step.from}-to-${step.to}.json`,
              step.changed.map(({ file, diff }) => ({ file, diff })),
            );
          }
          const app = yield* gmail.connect(1, "Step 1: connect my Gmail");
          const held = yield* gmail.holdTwo(app);
          yield* gmail.notesAcrossTheHold(app, held);
          yield* gmail.deployStep(4, "Step 4: archive newsletters as they arrive", app);
          expect(yield* gmail.linkHookRan(app)).toMatchObject({
            mode: "poll",
            email: gmail.ada.email,
            watchExpiresAt: null,
          });
          const topic = yield* gmail.watchWithTopic(app);
          yield* gmail.newsletterByPush(app, topic);
          yield* gmail.deployPageWithCli(app);
          const kept = yield* gmail.agent.succeeded(Schema.Array(Note))(
            "Notes from step 3 are there in step 5",
            app.slug,
            "list_notes",
            {},
          );
          expect(kept.map((entry) => entry.text)).toEqual([theNote]);
          yield* gmail.pressShortcuts(app);
          const unlinked = yield* gmail.agent.send(
            "DELETE",
            `${pages}/${app.id}/accounts/gmail/link`,
          );
          expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
          yield* eventually(
            gmail.emulator.watching(gmail.ada.email),
            (watched) => watched === undefined,
          );
          yield* recordApprovals(gmail.agent);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );

  it.effect(
    scenarios.localAppsGmailPoll.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* localAppsHost("local-apps-gmail-poll"));
          const { agent } = gmail;
          const app = yield* gmail.connect(4, "Deploy step 4");
          yield* gmail.linkHookRan(app);
          const alarmWakes = Effect.flatMap(
            agent.send("GET", `${agent.appApi(app)}/records/calls?kind=wake&outcome=ok&limit=500`),
            (response) => Schema.decodeUnknownEffect(Wakes)(response.body),
          ).pipe(Effect.map(({ calls }) => calls.filter((call) => call.via === "alarm").length));
          const measure = Effect.gen(function* () {
            const before = yield* alarmWakes;
            const started = Date.now();
            yield* Effect.sleep("3 minutes");
            const wakes = (yield* alarmWakes) - before;
            const elapsed = Date.now() - started;
            return {
              wakes,
              minutes: elapsed / 60_000,
              perHour: Math.round((wakes * 3_600_000) / elapsed),
            };
          });
          yield* gmail.emulator.deliver(gmail.ada.email, {
            from: "The Weekly <news@weekly.example>",
            to: gmail.ada.email,
            subject: "The Weekly, issue 7",
            body: "This week in everything.",
            headers: { "List-Unsubscribe": "<https://weekly.example/unsubscribe>" },
          });
          yield* eventually(
            gmail.search(
              app,
              "With no topic, the minutely check archives the newsletter",
              "in:inbox",
            ),
            (inbox) => !inbox.some((message) => message.subject.startsWith("The Weekly")),
            150,
          ).pipe(
            Effect.tapError(() =>
              Effect.flatMap(
                agent.send("GET", `${agent.appApi(app)}/runs?kind=scheduled&name=poll-inbox`),
                (runs) => agent.evidence.json("poll-runs-when-it-failed.json", runs.body),
              ),
            ),
          );
          const polling = yield* measure;
          yield* agent.evidence.json("wakes-when-polling.json", polling);
          expect(polling.wakes).toBeGreaterThanOrEqual(2);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );

  it.effect(
    scenarios.localAppsGmailPush.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* localAppsHost("local-apps-gmail-push"));
          const { agent } = gmail;
          const app = yield* gmail.connect(4, "Deploy step 4");
          yield* gmail.linkHookRan(app);
          const topic = yield* gmail.watchWithTopic(app);
          const alarmWakes = Effect.flatMap(
            agent.send("GET", `${agent.appApi(app)}/records/calls?kind=wake&outcome=ok&limit=500`),
            (response) => Schema.decodeUnknownEffect(Wakes)(response.body),
          ).pipe(Effect.map(({ calls }) => calls.filter((call) => call.via === "alarm").length));
          yield* Effect.sleep("10 seconds");
          const before = yield* alarmWakes;
          const started = Date.now();
          yield* Effect.sleep("3 minutes");
          const wakes = (yield* alarmWakes) - before;
          const elapsed = Date.now() - started;
          const pushing = {
            wakes,
            minutes: elapsed / 60_000,
            perHour: Math.round((wakes * 3_600_000) / elapsed),
          };
          yield* agent.evidence.json("wakes-when-pushed.json", pushing);
          expect(pushing.wakes).toBeLessThanOrEqual(1);
          yield* gmail.newsletterByPush(app, topic);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );

  it.effect(
    scenarios.localAppsGmailPage.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* localAppsHost("local-apps-gmail-page"));
          const app = yield* gmail.connect(4, "Steps 1 to 4 as one deploy");
          yield* gmail.noteOnThePlan(app);
          const unbuilt = yield* gmail.deployThroughMcp(
            5,
            "An agent deploys step 5 through MCP alone, with no page builder",
            app,
          );
          yield* gmail.agent.evidence.json("what-an-agent-sees-with-no-page-builder.json", unbuilt);
          expect(
            unbuilt.execution.value.warnings ?? [],
            "Executor's own build builds the page, with no page builder and nothing built beforehand, so the deploy warns of nothing",
          ).toEqual([]);
          yield* gmail.deployPageWithCli(app);
          yield* gmail.pressShortcuts(app);
          yield* recordApprovals(gmail.agent);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.localAppsGmailPageMcp.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* localAppsHost("local-apps-gmail-page-mcp"));
          const app = yield* gmail.connect(4, "Steps 1 to 4 as one deploy");
          yield* gmail.noteOnThePlan(app);
          const built = yield* gmail.deployThroughMcp(
            5,
            "Build me an inbox: step 5 through MCP alone",
            app,
          );
          yield* gmail.agent.evidence.json(
            "what-an-agent-sees-with-the-sandboxed-builder.json",
            built,
          );
          expect(built.execution.value.warnings ?? []).toEqual([]);
          yield* gmail.pressShortcuts(app);
          yield* recordApprovals(gmail.agent);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
