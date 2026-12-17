import { expect } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { journey, type HostedPerson, type JourneyContext } from "../src/implementation/harness.ts";
import {
  archivedCloud,
  archivedSelfHost,
  appsLoginCloud,
  appsLoginInvalidHost,
  appsLoginSelfHost,
  appsNoSignInHost,
  approvedCloud,
  approvedSelfHost,
  deniedCloud,
  deniedSelfHost,
  logoutCloud,
  logoutSelfHost,
  noSignInCloud,
  noSignInSelfHost,
  whoami,
  wrongCodeCloud,
  wrongCodeSelfHost,
} from "../src/journeys/cli-sign-in.ts";
import { approveInBrowserCloud } from "../src/journeys/cli-sign-in-approvals.ts";
import { cloneCloud, cloneSelfHost } from "../src/journeys/cli-sign-in-git.ts";
import {
  installCloud,
  publishCloud,
  publishRefusedCloud,
  signedPackageCloud,
} from "../src/journeys/cli-sign-in-publish.ts";
import { builtInAppInstalling, openRequest, printedLink } from "./support/device.ts";
import { openAppTab, openSignedIn } from "./support/hosted.ts";
import { createNotebook, createSource, greeter, publisherDid } from "./support/hosted-apps.ts";
import { answer, Linked } from "./support/approvals.ts";
import { approveDevice, setOrganizationArchived } from "./support/people.ts";

journey(appsNoSignInHost, ({ cli, local }) =>
  Effect.gen(function* () {
    const listing = yield* cli.run(["apps", "list", "--host", local.url], { host: "none" });
    expect(listing.exitCode).toBe(1);
    expect(listing.stderr).toContain("Run executor login");
    expect(listing.stderr).not.toContain("To sign in, open");
  }),
);

const Whoami = Schema.Struct({
  host: Schema.String,
  organization: Schema.Null,
  access: Schema.Struct({ kind: Schema.String }),
});

journey(whoami, ({ cli, local }) =>
  Effect.gen(function* () {
    const printed = yield* cli.run(["whoami"]);
    expect(printed.exitCode).toBe(0);
    const decoded = Schema.decodeUnknownSync(Schema.fromJsonString(Whoami))(printed.rawStdout);
    expect(decoded.host).toBe(local.url);
    expect(decoded.access.kind).toBe("all");
    const nowhere = yield* cli.run(["whoami"], { host: "none" });
    expect(nowhere.exitCode).toBe(1);
    expect(nowhere.stderr).toContain("No Executor host is named or signed in to.");
  }),
);

for (const declaration of [noSignInSelfHost, noSignInCloud])
  journey(declaration, ({ cli }) =>
    Effect.gen(function* () {
      const listing = yield* cli.run(["apps", "list"]);
      expect(listing.exitCode).toBe(1);
      expect(yield* cli.json(listing)).toMatchObject({ error: { code: "NotSignedIn" } });
      expect(listing.stderr).toContain("Run executor login");
      expect(listing.stderr).not.toContain("To sign in, open");
    }),
  );

const Signed = Schema.Struct({
  organization: Schema.Struct({ slug: Schema.String }),
  access: Schema.Struct({ kind: Schema.String }),
  mode: Schema.String,
});
const linkOf = (match: RegExpMatchArray | undefined) => {
  expect(match?.[1]).toBeDefined();
  return match?.[1] ?? "";
};

for (const declaration of [approvedSelfHost, approvedCloud])
  journey(declaration, ({ cli, web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted);
      const login = yield* cli.start(["login"]);
      yield* openRequest(web, linkOf(yield* login.stderrUntil(printedLink)));
      const approval = yield* web.checkpoint("approval");
      expect(approval).toContain('combobox "Access": All apps');
      yield* web.act("open the Access choices", (page) =>
        page.getByRole("combobox", { name: "Access" }).click(),
      );
      yield* web.act("see All apps", (page) =>
        page.getByRole("option", { name: /^All apps/u }).waitFor(),
      );
      const access = yield* web.checkpoint("access");
      expect(access).toContain("and deploying apps");
      yield* web.act("close the Access choices", (page) => page.keyboard.press("Escape"));
      yield* web.act("open the Approvals choices", (page) =>
        page.getByRole("combobox", { name: "Approvals" }).click(),
      );
      yield* web.act("see the approval modes", (page) =>
        page.getByRole("option", { name: /^Through your agent/u }).waitFor(),
      );
      yield* web.checkpoint("approvals");
      yield* web.act("answer approvals through the agent", (page) =>
        page.getByRole("option", { name: /^Through your agent/u }).click(),
      );
      yield* web.act("connect", (page) => page.getByRole("button", { name: "Connect" }).click());
      yield* web.act("see the device connected", (page) =>
        page.getByText("Your device is connected.").waitFor(),
      );
      yield* web.checkpoint("connected");
      const signedIn = yield* login.result;
      expect(signedIn.exitCode).toBe(0);
      const who = Schema.decodeUnknownSync(Schema.fromJsonString(Signed))(
        (yield* cli.run(["whoami"])).rawStdout,
      );
      expect(who.organization.slug).toBe(hosted.organization?.slug);
      expect(who.access.kind).toBe("all");
      expect(who.mode).toBe("model");
      if (hosted.product === "cloud") {
        const framework = yield* cli.run(["apps", "framework"]);
        expect(framework.exitCode).toBe(0);
      } else {
        const listing = yield* cli.run(["apps", "list"], {
          unorderedBy: "slug",
          unsettled: "repository",
        });
        expect(listing.exitCode).toBe(0);
        expect(Array.isArray(yield* cli.json(listing))).toBe(true);
      }
    }),
  );

for (const declaration of [deniedSelfHost, deniedCloud])
  journey(declaration, ({ cli, web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted);
      const login = yield* cli.start(["login"]);
      yield* openRequest(web, linkOf(yield* login.stderrUntil(printedLink)));
      yield* web.act("deny", (page) => page.getByRole("button", { name: "Deny" }).click());
      yield* web.act("see the answer", (page) =>
        page.getByRole("button", { name: "Deny" }).waitFor({ state: "detached" }),
      );
      const tree = yield* web.checkpoint("denied");
      expect(tree).toContain("Request denied");
      const ended = yield* login.result;
      expect(ended.exitCode).toBe(1);
      const listing = yield* cli.run(["apps", "list"]);
      expect(listing.exitCode).toBe(1);
      expect(listing.stderr).toContain("Run executor login");
    }),
  );

for (const declaration of [archivedSelfHost, archivedCloud])
  journey(declaration, ({ cli, web, hosted }) =>
    Effect.gen(function* () {
      yield* setOrganizationArchived(hosted, true);
      yield* openSignedIn(web, hosted);
      const login = yield* cli.start(["login"]);
      const link = (yield* login.stderrUntil(printedLink))?.[1] ?? "";
      expect(link).not.toBe("");
      yield* web.actWhileLoading(
        "open the link the command printed",
        builtInAppInstalling,
        async (page) => {
          await page.goto(link);
          await page.getByRole("heading", { level: 1, name: "Connect to Executor" }).waitFor();
        },
      );
      const none = yield* web.checkpoint("none");
      expect(none).not.toContain('button "Connect"');
      expect(none).toContain('button "Deny"');
      yield* web.act("deny", (page) => page.getByRole("button", { name: "Deny" }).click());
      yield* web.act("see the answer", (page) =>
        page.getByRole("button", { name: "Deny" }).waitFor({ state: "detached" }),
      );
      expect((yield* login.result).exitCode).toBe(1);
      expect((yield* cli.run(["whoami"])).exitCode).toBe(1);
    }),
  );

for (const declaration of [logoutSelfHost, logoutCloud])
  journey(declaration, ({ cli, web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted);
      const login = yield* cli.start(["login"]);
      yield* openRequest(web, linkOf(yield* login.stderrUntil(printedLink)));
      yield* web.act("connect", (page) => page.getByRole("button", { name: "Connect" }).click());
      expect((yield* login.result).exitCode).toBe(0);
      expect((yield* cli.run(["whoami"])).exitCode).toBe(0);
      const out = yield* cli.run(["logout"]);
      expect(out.exitCode).toBe(0);
      const who = yield* cli.run(["whoami"]);
      expect(who.exitCode).toBe(1);
      const listing = yield* cli.run(["apps", "list"]);
      expect(listing.exitCode).toBe(1);
      expect(listing.stderr).toContain("Run executor login");
    }),
  );

for (const declaration of [wrongCodeSelfHost, wrongCodeCloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, "/device?user_code=BBBB-CCCC");
      yield* web.act("see the answer", (page) =>
        page.getByRole("heading", { level: 1 }).first().waitFor(),
      );
      const tree = yield* web.checkpoint("refused");
      expect(tree).not.toContain('button "Connect"');
    }),
  );

const Published = Schema.Struct({ name: Schema.String, commit: Schema.String });
const Installed = Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) });

const publishable = (hosted: HostedPerson, name: string | undefined, app = "Greeter") =>
  createSource(hosted, {
    name: app,
    deploy: false,
    files: (version) => ({
      "index.ts": greeter("Hello"),
      "package.json": JSON.stringify({
        ...(name === undefined ? {} : { name }),
        type: "module",
        dependencies: { apps: version },
      }),
    }),
  });

const scopedName = (hosted: HostedPerson) =>
  `@${hosted.organization?.slug ?? ""}.executor.community/greeter`;

const signCliIn = (
  cli: JourneyContext<typeof publishCloud>["cli"],
  web: Parameters<typeof openSignedIn>[0] &
    Parameters<typeof openRequest>[0] & { readonly settled: Effect.Effect<void, unknown> },
  hosted: HostedPerson,
) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted);
    yield* web.settled;
    const login = yield* cli.start(["login"]);
    yield* openRequest(web, linkOf(yield* login.stderrUntil(printedLink)));
    yield* web.act("connect", (page) => page.getByRole("button", { name: "Connect" }).click());
    yield* web.act("see the device connected", (page) =>
      page.getByText("Your device is connected.").waitFor(),
    );
    expect((yield* login.result).exitCode).toBe(0);
  });

journey(publishCloud, ({ cli, web, hosted }) =>
  Effect.gen(function* () {
    const name = scopedName(hosted);
    const app = yield* publishable(hosted, name);
    const files = yield* app.files;
    expect(files["package.json"]).toContain(name);
    yield* signCliIn(cli, web, hosted);
    const history = yield* cli.run(["apps", "history", "--app", app.id]);
    const [latest] = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Array(Schema.Struct({ commit: Schema.String }))),
    )(history.rawStdout);
    const published = yield* cli.run([
      "apps",
      "publish",
      "--app",
      app.id,
      "--commit",
      latest?.commit ?? "",
    ]);
    expect(published.exitCode).toBe(0);
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(Published))(published.rawStdout).name,
    ).toBe(name);
    const listed = yield* cli.run(["apps", "published"]);
    expect(listed.exitCode).toBe(0);
    expect(listed.rawStdout).toContain(name);
    const removed = yield* cli.run(["apps", "unpublish", "--package", name]);
    expect(removed.exitCode).toBe(0);
    const after = yield* cli.run(["apps", "published"]);
    expect(after.rawStdout).not.toContain(name);
  }),
);

journey(publishRefusedCloud, ({ cli, web, hosted }) =>
  Effect.gen(function* () {
    const unnamed = yield* publishable(hosted, undefined);
    const elsewhere = yield* publishable(
      hosted,
      "@someone-else.executor.community/greeter",
      "Elsewhere",
    );
    yield* signCliIn(cli, web, hosted);
    const head = (app: string) =>
      cli.run(["apps", "history", "--app", app]).pipe(
        Effect.flatMap((result) =>
          Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Array(Schema.Struct({ commit: Schema.String }))),
          )(result.rawStdout),
        ),
        Effect.map(([latest]) => latest?.commit ?? ""),
      );
    const noName = yield* cli.run([
      "apps",
      "publish",
      "--app",
      unnamed.id,
      "--commit",
      yield* head(unnamed.id),
    ]);
    expect(noName.exitCode).toBe(1);
    const otherScope = yield* cli.run([
      "apps",
      "publish",
      "--app",
      elsewhere.id,
      "--commit",
      yield* head(elsewhere.id),
    ]);
    expect(otherScope.exitCode).toBe(1);
    const listed = yield* cli.run(["apps", "published"]);
    expect(listed.rawStdout).not.toContain("greeter");
  }),
);

const Publisher = Schema.Struct({
  did: Schema.String,
  defaultHandle: Schema.String,
  customHandle: Schema.Null,
  handles: Schema.Array(Schema.String),
  verificationPath: Schema.String,
});
const Refusal = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    details: Schema.Struct({ reason: Schema.String, domain: Schema.String }),
  }),
});

journey(signedPackageCloud, ({ cli, web, hosted }) =>
  Effect.gen(function* () {
    const handle = `${hosted.organization?.slug ?? ""}.executor.community`;
    const did = yield* publisherDid(hosted);
    yield* signCliIn(cli, web, hosted);
    const shown = yield* cli.run(["apps", "publisher"]);
    expect(shown.exitCode).toBe(0);
    const publisher = Schema.decodeUnknownSync(Schema.fromJsonString(Publisher))(shown.rawStdout);
    expect(publisher).toEqual({
      did,
      defaultHandle: handle,
      customHandle: null,
      handles: [handle],
      verificationPath: "/.well-known/atproto-did",
    });
    expect(did).toMatch(/^did:web:.+:publishers:[a-z2-7]+$/u);
    const refused = yield* cli.run(["apps", "publisher", "claim", "--domain", handle]);
    expect(refused.exitCode).toBe(1);
    expect(Schema.decodeUnknownSync(Schema.fromJsonString(Refusal))(refused.rawStdout)).toEqual({
      error: { code: "DomainClaimRefused", details: { reason: "invalid-handle", domain: handle } },
    });
    expect(refused.stderr).toContain("Next step: Run executor apps publisher claim --domain");
    const after = yield* cli.run(["apps", "publisher"]);
    expect(Schema.decodeUnknownSync(Schema.fromJsonString(Publisher))(after.rawStdout)).toEqual(
      publisher,
    );
    const path = "skills/ops/guide.md";
    const app = yield* createSource(hosted, {
      name: "Operations",
      deploy: false,
      files: (version) => ({
        "index.ts": greeter("Hello"),
        "package.json": JSON.stringify({
          name: `@${handle}/operations`,
          version: "1.0.0",
          type: "module",
          dependencies: { apps: version },
        }),
        "skills/ops/SKILL.md": "---\nname: ops\ndescription: Operations\n---\n",
        [path]: "é".repeat(32 * 1024) + "!",
      }),
    });
    const history = yield* cli.run(["apps", "history", "--app", app.id]);
    expect(history.exitCode).toBe(0);
    const [head] = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Array(Schema.Struct({ commit: Schema.String }))),
    )(history.rawStdout);
    const publishing = yield* cli.run([
      "apps",
      "publish-version",
      "--app",
      app.id,
      "--commit",
      head?.commit ?? "",
    ]);
    expect(publishing.exitCode).toBe(1);
    expect(yield* cli.json(publishing)).toMatchObject({
      error: {
        code: "PackageRegistryError",
        status: 400,
        details: { reason: "skill-listing-limit", skillLimit: { kind: "file-bytes", path } },
      },
    });
    expect(publishing.stderr).toContain(`Reduce ${path} to 64 KiB or less`);
  }),
);

journey(installCloud, ({ cli, web, hosted }) =>
  Effect.gen(function* () {
    const name = scopedName(hosted);
    const app = yield* publishable(hosted, name);
    yield* signCliIn(cli, web, hosted);
    const head = cli.run(["apps", "history", "--app", app.id]).pipe(
      Effect.flatMap((result) =>
        Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ commit: Schema.String }))),
        )(result.rawStdout),
      ),
      Effect.map(([latest]) => latest?.commit ?? ""),
    );
    const first = yield* head;
    expect((yield* cli.run(["apps", "publish", "--app", app.id, "--commit", first])).exitCode).toBe(
      0,
    );
    const installed = yield* cli.run([
      "apps",
      "install",
      "--package",
      name,
      "--commit",
      first,
      "--name",
      "Greeter copy",
    ]);
    expect(installed.exitCode).toBe(0);
    const copy = Schema.decodeUnknownSync(Schema.fromJsonString(Installed))(installed.rawStdout);
    expect(copy.activeVersion).not.toBeNull();
    yield* app.commit(
      {
        "index.ts": greeter("Bonjour"),
        "package.json": JSON.stringify({
          name,
          type: "module",
          dependencies: { apps: app.version },
        }),
      },
      "Greet in French",
    );
    expect(
      (yield* cli.run(["apps", "publish", "--app", app.id, "--commit", yield* head])).exitCode,
    ).toBe(0);
    const copied = yield* cli.run(["apps", "source", "--app", copy.id]);
    expect(copied.rawStdout).toContain("Hello");
    expect(copied.rawStdout).not.toContain("Bonjour");
    const copyHistory = yield* cli.run(["apps", "history", "--app", copy.id]);
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Unknown)))(
        copyHistory.rawStdout,
      ),
    ).toHaveLength(1);
  }),
);

const greeterSource = (greeting: string, version: string) => ({
  "index.ts": greeter(greeting),
  "package.json": JSON.stringify({ type: "module", dependencies: { apps: version } }),
});

for (const declaration of [cloneSelfHost, cloneCloud])
  journey(declaration, ({ cli, web, hosted }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const app = yield* createSource(hosted, {
        name: "Greeter",
        deploy: true,
        files: (version) => greeterSource("Hello", version),
      });
      yield* signCliIn(cli, web, hosted);
      const [deployed] = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Array(Schema.Struct({ commit: Schema.String }))),
      )((yield* cli.run(["apps", "history", "--app", app.id])).rawStdout);
      const address = (yield* cli.run(["apps", "git", "--app", app.id])).rawStdout.trim();
      expect(address).toMatch(/^https?:\/\//u);
      expect((yield* cli.git(["clone", address, "greeter"])).exitCode).toBe(0);
      yield* app.commit(greeterSource("Bonjour", app.version), "Greet in French");
      expect((yield* cli.git(["pull", "--ff-only"], { in: "greeter" })).exitCode).toBe(0);
      const index = path.join(cli.directory, "greeter", "index.ts");
      expect(yield* fs.readFileString(index)).toContain("Bonjour");
      yield* fs.writeFileString(index, greeter("Hola"));
      expect((yield* cli.git(["add", "index.ts"], { in: "greeter" })).exitCode).toBe(0);
      expect(
        (yield* cli.git(["commit", "-q", "-m", "Greet in Spanish"], { in: "greeter" })).exitCode,
      ).toBe(0);
      expect((yield* cli.git(["push", "origin", "main"], { in: "greeter" })).exitCode).toBe(0);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Source");
      yield* web.act("open History", (page) =>
        page
          .getByRole("tab", { name: /History/u })
          .or(page.getByRole("link", { name: /History/u }))
          .first()
          .click(),
      );
      yield* web.act("see the history", (page) =>
        page.getByText("Greet in French").first().waitFor(),
      );
      const pushed = yield* web.checkpoint("pushed");
      expect(pushed).toContain("Greet in Spanish");
      expect(pushed).toContain("Greet in French");
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Source");
      yield* web.act("see what is live", (page) =>
        page
          .getByText(/not deployed|up to date/u)
          .first()
          .waitFor(),
      );
      const live = yield* web.read("read the live commit", (page) =>
        page
          .getByRole("status")
          .filter({ hasText: "not deployed" })
          .locator("code")
          .getAttribute("title"),
      );
      expect(live).toBe(deployed?.commit);
      const marked = yield* web.checkpoint("not-deployed");
      expect(marked).toContain("2 newer commits not deployed");
    }),
  );

const Resumed = Schema.Struct({
  status: Schema.Literal("completed"),
  execution: Schema.Struct({ value: Schema.Struct({ value: Schema.Unknown }) }),
});

journey(approveInBrowserCloud, ({ cli, web, hosted }) =>
  Effect.gen(function* () {
    yield* createNotebook(hosted, { deploy: true, account: false });
    yield* openSignedIn(web, hosted);
    yield* web.settled;
    const login = yield* cli.start(["login"]);
    yield* openRequest(web, linkOf(yield* login.stderrUntil(printedLink)));
    yield* web.act("answer approvals in the browser", async (page) => {
      await page.getByRole("combobox", { name: "Approvals" }).click();
      await page.getByRole("option", { name: /^In your browser/u }).click();
    });
    yield* web.act("connect", (page) => page.getByRole("button", { name: "Connect" }).click());
    yield* web.act("see the device connected", (page) =>
      page.getByText("Your device is connected.").waitFor(),
    );
    expect((yield* login.result).exitCode).toBe(0);
    const called = yield* cli.run([
      "call",
      "tools.notebook.record",
      "--input",
      JSON.stringify({ message: "Water the plants" }),
    ]);
    const paused = Schema.decodeUnknownSync(Schema.fromJsonString(Linked))(called.rawStdout);
    yield* web.act("open the approval link the CLI printed", async (page) => {
      await page.goto(paused.approvalUrl);
      await page.getByRole("heading", { name: "Review tool request" }).waitFor();
    });
    const offered = yield* web.read("read the answers the page offers", (page) =>
      page.locator("form").getByRole("button").allTextContents(),
    );
    expect(offered).toEqual(expect.arrayContaining(["Approve", "Decline", "Cancel"]));
    expect(offered).not.toContain("Remember this approval");
    yield* answer(web, "Approve");
    const resumed = Schema.decodeUnknownSync(Resumed)(
      yield* cli.json(yield* cli.run(["resume", paused.requestId])),
    );
    expect(resumed.execution.value.value).toEqual({ saved: "Water the plants" });
  }),
);

journey(appsLoginInvalidHost, ({ cli }) =>
  Effect.gen(function* () {
    const login = yield* cli.run(["apps", "login", "--host", "not-an-origin"], { host: "none" });
    expect(login.exitCode).toBe(1);
    expect(login.stderr).toContain("Could not read this host's sign-in settings");
    expect(login.stderr).not.toContain("To sign in, open");
    const who = yield* cli.run(["whoami"], { host: "none" });
    expect(who.exitCode).toBe(1);
  }),
);

for (const declaration of [appsLoginSelfHost, appsLoginCloud])
  journey(declaration, ({ cli, hosted }) =>
    Effect.gen(function* () {
      const signIn = (command: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const running = yield* cli.start(command);
          const link = linkOf(yield* running.stderrUntil(printedLink));
          expect(yield* approveDevice(hosted, link)).toBe('{"status":"approved"}');
          const done = yield* running.result;
          expect(done.exitCode).toBe(0);
          return done;
        });
      const appsWork = Effect.gen(function* () {
        const who = Schema.decodeUnknownSync(Schema.fromJsonString(Signed))(
          (yield* cli.run(["whoami"])).rawStdout,
        );
        expect(who.organization.slug).toBe(hosted.organization?.slug);
        expect(who.access.kind).toBe("all");
        if (hosted.product === "cloud") {
          expect((yield* cli.run(["apps", "framework"])).exitCode).toBe(0);
          return;
        }
        const listing = yield* cli.run(["apps", "list"], {
          unorderedBy: "slug",
          unsettled: "repository",
        });
        expect(listing.exitCode).toBe(0);
        expect(Array.isArray(yield* cli.json(listing))).toBe(true);
      });

      const before = yield* cli.run(["apps", "list"]);
      expect(before.exitCode).toBe(1);
      const viaApps = yield* signIn(["apps", "login"]);
      yield* appsWork;
      expect((yield* cli.run(["logout"])).exitCode).toBe(0);
      expect((yield* cli.run(["apps", "list"])).exitCode).toBe(1);
      const viaLogin = yield* signIn(["login"]);
      yield* appsWork;
      expect(viaApps.stdout).toBe(viaLogin.stdout);
      const missing = yield* cli.run(["files", "get", "missing"]);
      expect(missing.exitCode).toBe(1);
      expect(yield* cli.json(missing)).not.toMatchObject({ error: { code: "NotSignedIn" } });
    }),
  );
