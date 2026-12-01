import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { emulatorRequest } from "./emulators.ts";
import { googleEmulator } from "./google-emulator.ts";
import { appFiles, type App, type AppsHost } from "./google-apps.ts";
import { eventually, pages } from "./gmail-ladder.ts";

const Mailboxes = Schema.Array(
  Schema.Struct({ id: Schema.String, label: Schema.String, email: Schema.NullOr(Schema.String) }),
);
const Read = Schema.Struct({ email: Schema.String, labels: Schema.Array(Schema.String) });
const Pushes = Schema.Array(
  Schema.Struct({ messageId: Schema.String, accountId: Schema.String, email: Schema.String }),
);
const Preview = Schema.Struct({
  pushes: Schema.Array(
    Schema.Struct({
      subscription: Schema.String,
      url: Schema.String,
      headers: Schema.Record(Schema.String, Schema.String),
      body: Schema.String,
    }),
  ),
});
const PushBody = Schema.fromJsonString(
  Schema.Struct({ message: Schema.Struct({ messageId: Schema.String }) }),
);

const serviceAccount = "gmail-push@ladder.iam.gserviceaccount.com";

export const manyMailboxes = (agent: AppsHost) =>
  Effect.gen(function* () {
    const emulator = yield* googleEmulator({
      name: `many-${randomUUID().slice(0, 8)}`,
      redirectUri: yield* agent.oauthCallback,
    });
    const work = { email: `ada-work-${randomUUID().slice(0, 8)}@example.com`, name: "Ada" };
    const home = { email: `ada-home-${randomUUID().slice(0, 8)}@example.com`, name: "Ada" };
    yield* emulator.addUser(work);
    yield* emulator.addUser(home);
    const oauthClient = yield* agent.saveOAuthClient(emulator);

    const files = yield* appFiles("many-mailboxes", emulator);
    const app: App = yield* agent.deploy("Deploy many-mailboxes", {
      name: "Many mailboxes",
      files,
    });
    yield* Effect.addFinalizer(() => agent.removeApp(app).pipe(Effect.orDie));

    const setting = (name: string, value: string) =>
      Effect.gen(function* () {
        const set = yield* agent.send("PUT", `${pages}/${app.id}/settings/${name}`, { value });
        expect(set.status, JSON.stringify(set.body)).toBe(200);
      });
    const topic = `projects/ladder/topics/many-${randomUUID().slice(0, 8)}`;
    const subscription = `${topic.replace("/topics/", "/subscriptions/")}-push`;
    yield* setting("PUBSUB_SUBSCRIPTION", subscription);
    yield* setting("PUBSUB_PUSH_SERVICE_ACCOUNT", serviceAccount);
    yield* setting("PUBSUB_TOPIC", topic);

    const mailboxes = (step: string) => agent.succeeded(Mailboxes)(step, app.slug, "mailboxes", {});
    expect(yield* mailboxes("Mailboxes before linking"), "none linked is an empty list").toEqual(
      [],
    );

    const link = (who: { readonly email: string }, label: string) =>
      agent.link(emulator, {
        app: app.id,
        oauthClient,
        email: who.email,
        requirement: "mail",
        scope: "user",
        label,
      });
    yield* link(work, "Work Gmail");
    yield* link(home, "Home Gmail");
    const both = yield* eventually(
      mailboxes("Both mailboxes, once their link hooks ran"),
      (listed) => listed.length === 2 && listed.every((entry) => entry.email !== null),
    );
    yield* agent.evidence.json("mailboxes-after-two-links.json", both);
    expect(
      both.map((entry) => [entry.label, entry.email]),
      "the second link adds beside the first",
    ).toEqual([
      ["Work Gmail", work.email],
      ["Home Gmail", home.email],
    ]);
    const [workId, homeId] = both.map((entry) => entry.id);

    for (const [id, who] of [
      [workId!, work],
      [homeId!, home],
    ] as const) {
      const read = yield* agent.succeeded(Read)(`Labels of ${who.email}`, app.slug, "labels", {
        accountId: id,
      });
      expect(read.email, "labels reads the mailbox its id names").toBe(who.email);
      expect(read.labels).toContain("INBOX");
    }
    const stranger = yield* agent.call("Labels of an id not mine", app.slug, "labels", {
      accountId: "acc_not_mine",
    });
    expect(stranger.execution.toolCalls.map((entry) => entry.outcome)).toEqual(["failure"]);
    expect(JSON.stringify(stranger.execution.value)).toContain(
      "No mail account acc_not_mine is linked for user:",
    );

    const address = new URL(
      yield* agent.succeeded(Schema.String)("The push address", app.slug, "push_address", {}),
    );
    yield* agent.learnOrigin(app, address.href);
    yield* emulatorRequest(emulator.base, "/_emulate/google/pubsub/subscriptions", {
      name: subscription,
      topic,
      push_endpoint: address.href,
      service_account_email: serviceAccount,
    });

    const pushed: Array<{ readonly messageId: string; readonly accountId: string }> = [];
    for (const [id, who] of [
      [workId!, work],
      [homeId!, home],
    ] as const) {
      yield* emulator.arrive({
        from: "Grace <grace@example.com>",
        to: who.email,
        subject: `For ${who.email}`,
        text: "Hello",
      });
      const preview = yield* emulatorRequest(emulator.base, "/_emulate/google/gmail/preview-push", {
        email: who.email,
      }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Preview)));
      const push = preview.pushes.find((candidate) => candidate.subscription === subscription);
      expect(push, `the emulator pushes ${who.email} through ${subscription}`).toBeDefined();
      if (agent.name === "cloud") continue;
      const answer = yield* agent.outside(app, address.pathname, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: push!.headers["authorization"] ?? "",
        },
        body: push!.body,
      });
      expect(answer.status, `the push for ${who.email}: ${answer.text}`).toBe(204);
      pushed.push({
        messageId: (yield* Schema.decodeUnknownEffect(PushBody)(push!.body)).message.messageId,
        accountId: id,
      });
    }
    const taken = yield* eventually(
      agent.succeeded(Pushes)("The pushes the app took", app.slug, "pushes", {}),
      (rows) => rows.length >= 2,
    );
    yield* agent.evidence.json("pushes-taken.json", taken);
    if (agent.name === "cloud") {
      expect(
        taken.map((row) => [row.email, row.accountId]).sort(),
        "each mailbox's push reaches that mailbox's account",
      ).toEqual(
        [
          [work.email, workId],
          [home.email, homeId],
        ].sort(),
      );
    } else {
      for (const sent of pushed)
        expect(
          taken.find((row) => row.messageId === sent.messageId)?.accountId,
          "each mailbox's push reaches that mailbox's account",
        ).toBe(sent.accountId);
    }

    const unlinked = yield* agent.send(
      "DELETE",
      `${pages}/${app.id}/accounts/mail/link?account=${encodeURIComponent(workId!)}`,
    );
    expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
    const left = yield* eventually(
      mailboxes("Mailboxes after unlinking the work one"),
      (listed) => listed.length === 1,
    );
    expect(
      left.map((entry) => [entry.id, entry.email]),
      "unlinking one leaves the other",
    ).toEqual([[homeId, home.email]]);
    const stillRead = yield* agent.succeeded(Read)("Labels of the one left", app.slug, "labels", {
      accountId: homeId,
    });
    expect(stillRead.email).toBe(home.email);
    return { app, workId, homeId };
  });
