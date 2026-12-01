import { expect } from "@effect/vitest";
import {
  Config,
  Effect,
  FileSystem,
  Path,
  Redacted,
  Schedule,
  Schema,
  Stream,
  TextDiff,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { randomUUID } from "node:crypto";
import { Browser } from "./browser.ts";
import { readAppDirectory } from "./app-source.ts";
import { localEntryCommand } from "./local-entry.ts";
import { googleEmulator } from "./google-emulator.ts";
import { type App, type AppsHost, appFiles, testApps } from "./google-apps.ts";

export const Message = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  subject: Schema.String,
  labels: Schema.Array(Schema.String),
});
export const Messages = Schema.Array(Message);
export const FullMessage = Schema.Struct({ ...Message.fields, body: Schema.String });
const Deliveries = Schema.Struct({
  deliveries: Schema.Array(
    Schema.Struct({
      subscription: Schema.String,
      status_code: Schema.NullOr(Schema.Finite),
      acknowledged: Schema.Boolean,
    }),
  ),
});

const subscriptionOf = (topic: string) => `${topic.replace("/topics/", "/subscriptions/")}-push`;

const Held = Schema.Struct({ holdId: Schema.String, sendsAt: Schema.Finite });
const HeldState = Schema.Struct({
  holdId: Schema.String,
  subject: Schema.String,
  state: Schema.String,
});
export const Note = Schema.Struct({
  id: Schema.Finite,
  message_id: Schema.String,
  text: Schema.String,
});
const NewsletterStatus = Schema.Struct({
  mode: Schema.String,
  email: Schema.NullOr(Schema.String),
  watchExpiresAt: Schema.NullOr(Schema.Finite),
  archived: Schema.Finite,
});
export const Wakes = Schema.Struct({
  calls: Schema.Array(Schema.Struct({ via: Schema.optional(Schema.NullOr(Schema.String)) })),
});
const Deployed = Schema.Struct({
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});

export const pages = "/dashboard/api/apps-host/apps";
export const theNote = "Ask Linus about the hiring line";

export const eventually = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  ready: (value: A) => boolean,
  seconds = 60,
) =>
  read.pipe(
    Effect.flatMap((value) =>
      ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: Math.ceil(seconds / 2) }),
  );

export const ladderChanges = Effect.gen(function* () {
  const steps = yield* Effect.forEach([1, 2, 3, 4, 5], (step) =>
    readAppDirectory(`${testApps}/gmail/step-${step}`),
  );
  return steps.slice(1).map((after, index) => {
    const before = new Map(steps[index]!.map((file) => [file.path, file.content]));
    const now = new Map(after.map((file) => [file.path, file.content]));
    const changed = [...now].flatMap(([file, content]) => {
      const earlier = before.get(file);
      if (earlier === content) return [];
      const edits = TextDiff.lines(earlier ?? "", content);
      const count = (tag: "Insert" | "Delete") =>
        edits.filter((edit) => edit._tag === tag).reduce((sum, edit) => sum + edit.items.length, 0);
      return [
        {
          file,
          kind: earlier === undefined ? "added" : "changed",
          linesAdded: count("Insert"),
          linesRemoved: count("Delete"),
          diff: TextDiff.unified(edits),
        },
      ];
    });
    const removed = [...before.keys()].filter((file) => !now.has(file));
    return { from: index + 1, to: index + 2, changed, removed };
  });
});

export const ladder = (agent: AppsHost) =>
  Effect.gen(function* () {
    const origin = agent.origin;
    const emulator = yield* googleEmulator({
      name: `gmail-${randomUUID().slice(0, 8)}`,
      redirectUri: yield* agent.oauthCallback,
    });
    const ada = { email: `ada-${randomUUID().slice(0, 8)}@example.com`, name: "Ada Lovelace" };
    yield* emulator.addUser(ada);
    for (const mail of [
      {
        from: "Grace Hopper <grace@example.com>",
        subject: "Lunch on Friday",
        body: "Shall we have lunch on Friday at one?",
      },
      {
        from: "Linus <linus@example.com>",
        subject: "Quarterly plan",
        body: "Here is the plan for the quarter.",
      },
    ]) {
      yield* emulator.deliver(ada.email, { ...mail, to: ada.email });
    }
    const oauthClient = yield* agent.saveOAuthClient(emulator);

    const search = (app: App, step: string, query: string) =>
      agent.succeeded(Messages)(step, app.slug, "search_mail", { query });
    const setting = (app: App, name: string, value: string) =>
      Effect.gen(function* () {
        const set = yield* agent.send("PUT", `${pages}/${app.id}/settings/${name}`, { value });
        expect(set.status, JSON.stringify(set.body)).toBe(200);
      });
    const deployStep = (step: number, label: string, app?: App) =>
      Effect.flatMap(appFiles(`gmail/step-${step}`, emulator), (files) =>
        agent.deploy(label, app === undefined ? { name: "Gmail", files } : { app: app.id, files }),
      );
    const deployThroughMcp = (step: number, label: string, app: App) =>
      Effect.gen(function* () {
        const files = yield* appFiles(`gmail/step-${step}`, emulator);
        const answer = yield* agent.tool(label, "call", {
          calls: agent.deployCall({ app: app.id, files }),
        });
        return yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({ ok: Schema.Literal(true), value: Deployed }),
            }),
          }),
        )(answer).pipe(
          Effect.map(({ execution }) => ({ execution: { value: execution.value.value } })),
        );
      });

    const connect = (step: number, label: string) =>
      Effect.gen(function* () {
        const app = yield* deployStep(step, label);
        yield* Effect.addFinalizer(() => agent.removeApp(app).pipe(Effect.orDie));
        yield* agent.link(emulator, {
          app: app.id,
          oauthClient,
          email: ada.email,
          requirement: "gmail",
          scope: "user",
          label: "Work Gmail",
        });
        return app;
      });

    const holdTwo = (app: App) =>
      Effect.gen(function* () {
        yield* deployStep(2, "Step 2: hold every email I send", app);
        yield* setting(app, "SEND_HOLD", "90 seconds");
        const hold = (subject: string) =>
          eventually(
            agent.call(`Send "${subject}"`, app.slug, "send_mail", {
              to: "grace@example.com",
              subject,
              body: "Held for a moment first.",
            }),
            (called) => called.execution.toolCalls[0]?.outcome === "success",
            30,
          ).pipe(
            Effect.flatMap(({ execution }) =>
              Schema.decodeUnknownEffect(Held)(execution.value.value),
            ),
          );
        return { cancelMe: yield* hold("Held: cancel me"), letGo: yield* hold("Held: let it go") };
      });

    const notesAcrossTheHold = (app: App, held: Effect.Success<ReturnType<typeof holdTwo>>) =>
      Effect.gen(function* () {
        yield* deployStep(3, "Step 3: notes on my emails, with two sends still held", app);
        const cancelled = yield* agent.succeeded(HeldState)(
          "Cancel a send held since step 2, after the redeploy",
          app.slug,
          "cancel_send",
          { holdId: held.cancelMe.holdId },
        );
        expect(["cancelling", "cancelled"]).toContain(cancelled.state);
        const plan = (yield* search(app, "Find the plan", "subject:Quarterly"))[0]!;
        const note = yield* agent.succeeded(Note)("Step 3 keeps a note", app.slug, "add_note", {
          messageId: plan.id,
          text: theNote,
        });
        expect(note.message_id).toBe(plan.id);
        const settled = yield* eventually(
          agent.succeeded(Schema.Array(HeldState))(
            "Where the held sends are",
            app.slug,
            "held_sends",
            {},
          ),
          (rows) =>
            rows.find((row) => row.holdId === held.letGo.holdId)?.state === "sent" &&
            rows.find((row) => row.holdId === held.cancelMe.holdId)?.state === "cancelled",
          150,
        );
        yield* agent.evidence.json("held-sends-across-the-step-3-deploy.json", settled);
        expect(
          (yield* search(app, "Sent mail after the hold", "in:sent subject:Held")).map(
            (message) => message.subject,
          ),
        ).toEqual(["Held: let it go"]);
      });

    const status = (app: App, step: string) =>
      agent.succeeded(NewsletterStatus)(step, app.slug, "newsletter_status", {});

    const linkHookRan = (app: App) =>
      eventually(
        status(app, "The link hook knows the mailbox"),
        (current) => current.email !== null,
      ).pipe(
        Effect.tapError(() =>
          Effect.gen(function* () {
            const hooks = yield* agent.send(
              "GET",
              `${agent.appApi(app)}/records/calls?kind=hook&limit=40`,
            );
            const linked = yield* agent.send("GET", `${pages}/${app.id}/accounts`);
            yield* agent.evidence.json("link-hook-when-no-mailbox-appeared.json", {
              hooks: hooks.body,
              accounts: linked.body,
            });
          }),
        ),
      );

    const pushServiceAccount = "gmail-push@ladder.iam.gserviceaccount.com";
    const watchWithTopic = (app: App) =>
      Effect.gen(function* () {
        const topic = `projects/ladder/topics/gmail-${randomUUID().slice(0, 8)}`;
        yield* setting(app, "PUBSUB_SUBSCRIPTION", subscriptionOf(topic));
        yield* setting(app, "PUBSUB_PUSH_SERVICE_ACCOUNT", pushServiceAccount);
        yield* setting(app, "PUBSUB_TOPIC", topic);
        yield* eventually(
          status(app, "The app restarted with the topic"),
          (current) => current.mode === "push",
        );
        const ran = yield* agent.send("POST", `${agent.appApi(app)}/jobs/renew-watches/run`);
        expect(ran.status, JSON.stringify(ran.body)).toBe(200);
        const watching = yield* eventually(
          status(app, "The renewal job registered for Gmail's notifications"),
          (current) => current.mode === "push" && current.watchExpiresAt !== null,
        ).pipe(
          Effect.tapError(() =>
            Effect.gen(function* () {
              const runs = yield* agent.send(
                "GET",
                `${agent.appApi(app)}/runs?kind=scheduled&name=renew-watches`,
              );
              const calls = yield* agent.send("GET", `${agent.appApi(app)}/records/calls?limit=40`);
              const traces =
                (runs.body as { runs?: ReadonlyArray<{ trace?: string | null }> }).runs ?? [];
              const spans = yield* Effect.forEach(traces, (run) =>
                run.trace === null || run.trace === undefined
                  ? Effect.succeed(null)
                  : Effect.map(
                      agent.send("GET", `${agent.appApi(app)}/records/traces/${run.trace}`),
                      (response) => response.body,
                    ),
              );
              const linked = yield* agent.send("GET", `${pages}/${app.id}/accounts`);
              yield* agent.evidence.json("renewal-job-when-no-watch-appeared.json", {
                accounts: linked.body,
                runNow: ran.body,
                runs: runs.body,
                traces: spans,
                calls: calls.body,
              });
            }),
          ),
        );
        expect(watching.email).toBe(ada.email);
        expect(yield* emulator.watching(ada.email)).toBe(topic);
        return topic;
      });

    const newsletterByPush = (app: App, topic: string) =>
      Effect.gen(function* () {
        const address = new URL(
          yield* agent.succeeded(Schema.String)("The push address", app.slug, "push_address", {}),
        );
        yield* agent.learnOrigin(app, address.href);
        const ours = subscriptionOf(topic);
        const intruders = `projects/intruder-${randomUUID().slice(0, 8)}/subscriptions/gmail-push`;
        yield* emulator.subscribe({
          name: ours,
          topic,
          pushEndpoint: address.href,
          serviceAccount: pushServiceAccount,
        });
        yield* emulator.subscribe({
          name: intruders,
          topic,
          pushEndpoint: address.href,
          serviceAccount: "pusher@intruder.iam.gserviceaccount.com",
        });
        yield* emulator.arrive({
          from: "The Weekly <news@weekly.example>",
          to: ada.email,
          subject: "The Weekly, issue 42",
          text: "This week in everything.",
          headers: {
            "List-Unsubscribe": "<https://weekly.example/unsubscribe>",
            "List-Id": "weekly.example",
          },
        });
        yield* emulator.arrive({
          from: "Grace Hopper <grace@example.com>",
          to: ada.email,
          subject: "Dinner next week",
          text: "Are you free for dinner next week?",
        });
        const pushes = yield* emulator.previewPushes(ada.email);
        const through = (name: string) => {
          const found = pushes.find((candidate) => candidate.subscription === name);
          expect(found, `the emulator pushes through ${name}`).toBeDefined();
          return found!;
        };
        const push = through(ours);
        const intrusion = through(intruders);
        expect(push.url).toBe(address.href);
        expect(intrusion.url).toBe(address.href);
        const authorization = push.headers["authorization"] ?? "";
        const forged = yield* agent.outside(app, address.pathname, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `${authorization.slice(0, -4)}AAAA`,
          },
          body: push.body,
        });
        expect(forged.status, forged.text).toBe(403);
        if (agent.name === "cloud") {
          const delivered = yield* eventually(
            Effect.map(emulator.deliveries, (record) => {
              const all = Schema.decodeUnknownSync(Deliveries)(record).deliveries;
              return {
                all,
                ours: all.filter((delivery) => delivery.subscription === ours),
                intruders: all.filter((delivery) => delivery.subscription === intruders),
              };
            }),
            (found) =>
              found.ours.some((delivery) => delivery.acknowledged) && found.intruders.length > 0,
          ).pipe(
            Effect.tapError(() =>
              Effect.gen(function* () {
                const pushes = yield* agent.send(
                  "GET",
                  `${agent.appApi(app)}/records/calls?limit=40`,
                );
                yield* agent.evidence.json("pushes-when-none-was-acknowledged.json", {
                  deliveries: yield* emulator.deliveries,
                  subscriptions: yield* emulator.subscriptions,
                  calls: pushes.body,
                });
              }),
            ),
          );
          yield* agent.evidence.json("pushes-the-emulator-delivered.json", delivered.all);
          expect(
            delivered.intruders.map((delivery) => [delivery.status_code, delivery.acknowledged]),
            "a push Google signed for another service account, through another subscription, is refused",
          ).toEqual(delivered.intruders.map(() => [403, false]));
        } else {
          const intruded = yield* agent.outside(app, address.pathname, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: intrusion.headers["authorization"] ?? "",
            },
            body: intrusion.body,
          });
          expect(
            intruded.status,
            `a push Google signed for another service account, through another subscription, is refused: ${intruded.text}`,
          ).toBe(403);
          const pushed = yield* agent.outside(app, address.pathname, {
            method: "POST",
            headers: { "content-type": "application/json", authorization },
            body: push.body,
          });
          expect(pushed.status, pushed.text).toBe(204);
        }
        const inbox = yield* eventually(
          search(app, "The newsletter left the inbox with no agent asking", "in:inbox"),
          (rows) => !rows.some((message) => message.subject.startsWith("The Weekly")),
        );
        expect(inbox.map((message) => message.subject)).toEqual(
          expect.arrayContaining(["Dinner next week", "Quarterly plan"]),
        );
      });

    const deployPageWithCli = (app: App) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const author = yield* fs.makeTempDirectoryScoped({ prefix: "gmail-step-5-" });
        for (const file of yield* appFiles("gmail/step-5", emulator)) {
          yield* fs.makeDirectory(path.dirname(path.join(author, file.path)), { recursive: true });
          yield* fs.writeFileString(path.join(author, file.path), file.content);
        }
        const registry = yield* Config.String("E2E_NPM_REGISTRY").pipe(
          Config.withDefault("https://registry.npmjs.org"),
          Effect.orDie,
        );
        yield* agent.evidence.step(
          "The author installs the app's dependencies, apps included, from the registry",
          processes.string(
            ChildProcess.make("bun", ["install", "--ignore-scripts", "--no-progress"], {
              cwd: author,
              env: {
                BUN_CONFIG_REGISTRY: registry,
                BUN_INSTALL_CACHE_DIR: path.join(author, ".bun-cache"),
              },
              extendEnv: true,
            }),
          ),
        );
        yield* fs.remove(path.join(author, ".bun-cache"), { recursive: true, force: true });
        yield* fs.remove(path.join(author, "bun.lock"), { force: true });
        const installed = JSON.parse(
          yield* fs.readFileString(path.join(author, "node_modules/apps/package.json")),
        ) as { version: string };
        const pinned = (
          JSON.parse(yield* fs.readFileString(path.join(author, "package.json"))) as {
            dependencies: Record<string, string>;
          }
        ).dependencies["apps"];
        expect(installed.version, "the author has the published apps the app pins").toBe(pinned);
        const inShell = (
          step: string,
          command: string,
          args: ReadonlyArray<string>,
          cwd: string,
          env: Record<string, string>,
        ) =>
          agent.evidence.step(
            step,
            Effect.scoped(
              Effect.gen(function* () {
                const child = yield* processes.spawn(
                  ChildProcess.make(command, args, {
                    cwd,
                    extendEnv: false,
                    env: { PATH: process.env.PATH ?? "", HOME: author, DO_NOT_TRACK: "1", ...env },
                    stdout: "pipe",
                    stderr: "pipe",
                    forceKillAfter: "3 seconds",
                  }),
                );
                const [code, stdout, stderr] = yield* Effect.all(
                  [
                    child.exitCode,
                    child.stdout.pipe(Stream.decodeText(), Stream.mkString),
                    child.stderr.pipe(Stream.decodeText(), Stream.mkString),
                  ],
                  { concurrency: 3 },
                ).pipe(Effect.timeout("180 seconds"));
                expect(Number(code), `${step}\n${stdout}\n${stderr}`).toBe(0);
                expect(stdout).not.toContain("PageNotBuilt");
                return stdout;
              }),
            ),
          );
        if (agent.name !== "local") {
          const source = yield* readAppDirectory(author);
          expect(
            source.map((file) => file.path),
            "the author sends the page's source, with nothing built",
          ).not.toContain("ui/dist/index.html");
          yield* agent.deploy(
            "Step 5: the author's checkout is deployed as it is, source only, and Executor builds the page from it",
            {
              app: app.id,
              files: source,
            },
          );
          return;
        }
        const entry = localEntryCommand(path.resolve("apps/local/server/src/bin.ts"), [
          "apps",
          "deploy",
          "--host",
          origin,
          "--app",
          app.id,
          "--files",
          author,
        ]);
        yield* inShell(
          "Step 5: the author deploys with the CLI, and Executor builds the page",
          entry.command,
          entry.args,
          author,
          { EXECUTOR_API_KEY: Redacted.value(agent.target.apiKey) },
        );
      });

    const noteOnThePlan = (app: App) =>
      Effect.gen(function* () {
        const plan = (yield* search(app, "Find the plan", "subject:Quarterly"))[0]!;
        yield* agent.succeeded(Note)("Keep a note on the plan", app.slug, "add_note", {
          messageId: plan.id,
          text: theNote,
        });
      });

    const pressShortcuts = (app: App) =>
      Effect.gen(function* () {
        const browser = yield* Browser;
        yield* agent.signInBrowser;
        const appOrigin = yield* agent.appOrigin(app);
        yield* browser.use("Open the inbox page", (page) => page.goto(appOrigin));
        yield* browser.use("The page lists the inbox", (page) =>
          page.getByTestId("inbox").getByText("Quarterly plan").waitFor(),
        );
        yield* browser.use("The shortcuts are listed", (page) =>
          page.getByTestId("shortcuts").getByText("Archive").waitFor(),
        );
        const order = yield* browser.use("Read the inbox order", (page) =>
          page.getByTestId("inbox").locator("li").allInnerTexts(),
        );
        const selectedRow = () =>
          browser.use("Read the selected message", (page) =>
            page.getByTestId("inbox").locator('li[aria-selected="true"]').innerText(),
          );
        const select = (subject: string) =>
          Effect.gen(function* () {
            for (let press = 0; press < order.length; press++) {
              yield* browser.use("Press k", (page) => page.keyboard.press("k"));
            }
            for (let press = 0; press <= order.length; press++) {
              if ((yield* selectedRow()).includes(subject)) return;
              yield* browser.use("Press j", (page) => page.keyboard.press("j"));
            }
            return yield* Effect.die(`j never selected ${subject}: ${JSON.stringify(order)}`);
          });
        yield* select("Quarterly plan");
        yield* browser.use("Press Enter to open the plan", (page) => page.keyboard.press("Enter"));
        yield* browser.use("The reader shows the note", (page) =>
          page.getByTestId("notes").getByText(theNote).waitFor(),
        );
        yield* browser.use("Press Escape to go back", (page) => page.keyboard.press("Escape"));
        yield* select("Lunch on Friday");
        const lunchId = yield* browser.use("Read the selected message's id", (page) =>
          page.getByTestId("inbox").locator('li[aria-selected="true"]').getAttribute("data-id"),
        );
        expect(lunchId).not.toBeNull();
        yield* browser.use("Press s to star it", (page) => page.keyboard.press("s"));
        yield* browser.use("It shows as starred", (page) =>
          page
            .getByTestId("inbox")
            .locator(`li[data-id="${lunchId}"][data-starred="true"]`)
            .waitFor(),
        );
        yield* browser.use("Press e to archive it", (page) => page.keyboard.press("e"));
        yield* browser.use("It leaves the list", (page) =>
          page
            .getByTestId("inbox")
            .locator(`li[data-id="${lunchId}"]`)
            .waitFor({ state: "detached" }),
        );
        const starred = yield* search(app, "Gmail after the keyboard", "is:starred");
        yield* agent.evidence.json("after-the-keyboard.json", { order, starred });
        expect(starred.map((message) => message.id)).toEqual([lunchId]);
        expect(starred[0]!.labels).not.toContain("INBOX");
      });

    return {
      agent,
      emulator,
      ada,
      oauthClient,
      search,
      deployStep,
      deployThroughMcp,
      connect,
      holdTwo,
      notesAcrossTheHold,
      linkHookRan,
      watchWithTopic,
      newsletterByPush,
      deployPageWithCli,
      noteOnThePlan,
      pressShortcuts,
    };
  });

export const recordApprovals = (agent: AppsHost) =>
  Effect.flatMap(agent.approvals, (prompts) =>
    agent.evidence.json(
      "approvals-the-person-gave.json",
      prompts.map((entry) => entry.step),
    ),
  );
