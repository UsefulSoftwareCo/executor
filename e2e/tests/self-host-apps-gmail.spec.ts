import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Browser } from "../support/browser.ts";
import { returnProviderRedirectsToServer } from "../support/provider-return.ts";
import { McpClient } from "../support/mcp-client.ts";
import { gmailSendAcrossHostDeath } from "../support/gmail-send-across-host-death.ts";
import { selfHostAppsHost } from "../support/google-apps.ts";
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

layer(HostedLive, { excludeTestServices: true })("Self-host Gmail test app", (it) => {
  it.effect(
    scenarios.selfHostAppsGmailSendAcrossHostDeath.title,
    (context) =>
      withHostedCase(
        context,
        gmailSendAcrossHostDeath(selfHostAppsHost, "self-host-apps-gmail-death").pipe(
          Effect.provide(McpClient.layer),
        ),
      ),
    300_000,
  );
  it.effect(scenarios.selfHostAppsGmailConnect.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const gmail = yield* ladder(yield* selfHostAppsHost("self-host-apps-gmail"));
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
        expect(told).toContain("gmail is not linked for user");
        expect(told).toContain(`/apps/${app.id}`);
        const browser = yield* Browser;
        const appOrigin = yield* agent.appOrigin(app);
        const appHost = new URL(appOrigin).host;
        yield* agent.signInBrowser;
        yield* browser.use("Start linking Gmail from the app's own address", (page) =>
          page
            .goto(`${appOrigin}/_executor/accounts/link?name=gmail&return=%2Flinked`)
            .then(() => page.getByText("Connect Gmail").first().waitFor({ timeout: 60_000 })),
        );
        yield* browser.checkpoint("linking Gmail started from the app");
        const callback = new URL(yield* agent.oauthCallback);
        const providerReturn = yield* returnProviderRedirectsToServer({
          provider: gmail.emulator.base,
          callback: callback.href,
          server: agent.origin,
        });
        const landed = yield* browser.use(
          "Sign in to Google as the member, and land back on the app",
          (page) =>
            Promise.all([
              page.waitForResponse(
                (response) => {
                  const url = new URL(response.url());
                  return url.host === appHost && url.pathname === "/linked";
                },
                { timeout: 60_000 },
              ),
              page
                .getByRole("button", { name: /^(Connect|Continue to) Gmail$/u })
                .click({ timeout: 30_000 })
                .then(() => page.getByText(gmail.ada.email).first().click({ timeout: 30_000 })),
            ]).then(([response]) => response.status()),
        );
        expect(landed, "the app answered the return itself, not a sign-in redirect").toBe(404);
        const returned = yield* providerReturn.returned;
        expect(returned).toHaveLength(1);
        const reported = new URL(returned[0]!.from);
        const reached = new URL(returned[0]!.to);
        expect(reported.pathname).toBe(callback.pathname);
        expect(reached.pathname).toBe(reported.pathname);
        expect(reached.search).toBe(reported.search);
        expect(reached.searchParams.get("tenant")).toBe(callback.searchParams.get("tenant"));
        expect(reached.searchParams.get("code")).not.toBeNull();
        expect(reached.searchParams.get("state")).not.toBeNull();
        yield* browser.checkpoint("back on the app after linking Gmail");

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
    scenarios.selfHostAppsGmailHoldNotes.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* selfHostAppsHost("self-host-apps-gmail-hold-notes"));
          const app = yield* gmail.connect(1, "Step 1: connect my Gmail");
          const held = yield* gmail.holdTwo(app);
          yield* gmail.notesAcrossTheHold(app, held);
          yield* recordApprovals(gmail.agent);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.selfHostAppsGmailLadder.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* selfHostAppsHost("self-host-apps-gmail-ladder"));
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
    scenarios.selfHostAppsGmailPoll.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* selfHostAppsHost("self-host-apps-gmail-poll"));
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
    scenarios.selfHostAppsGmailPush.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* selfHostAppsHost("self-host-apps-gmail-push"));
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
    scenarios.selfHostAppsGmailPage.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const gmail = yield* ladder(yield* selfHostAppsHost("self-host-apps-gmail-page"));
          const app = yield* gmail.connect(4, "Steps 1 to 4 as one deploy");
          yield* gmail.noteOnThePlan(app);
          const built = yield* gmail.deployThroughMcp(
            5,
            "Build me an inbox: step 5 through MCP alone, built by self-host",
            app,
          );
          yield* gmail.agent.evidence.json(
            "what-an-agent-sees-when-self-host-builds-the-page.json",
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
