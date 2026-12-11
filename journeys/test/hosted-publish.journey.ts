import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect } from "effect";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import { fix, membersRefused, otherScope, publish } from "../src/journeys/hosted-publish.ts";
import { hoverDisabled, openSignedIn, seeApp } from "./support/hosted.ts";
import { shareApp } from "./support/hosted-notebook.ts";
import { appPath, createSource, greeter } from "./support/hosted-apps.ts";

const named = (hosted: HostedPerson, name: string | undefined) =>
  createSource(hosted, {
    name: "Greeter",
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

const scope = (hosted: HostedPerson) => `@${hosted.organization?.slug ?? ""}.executor.community`;

const openPublish = (
  web: Parameters<typeof openSignedIn>[0],
  hosted: HostedPerson,
  app: { readonly id: string },
) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, appPath(hosted, app.id));
    yield* web.act("choose Publish", (page) =>
      page.getByRole("main").getByRole("button", { name: "Publish" }).click(),
    );
    yield* web.act("see the publication details", (page) =>
      page
        .getByRole("dialog", { name: "Publish Greeter" })
        .getByRole("button", { name: /^(Publish|OK|Rename and continue)$/u })
        .first()
        .waitFor(),
    );
  });

journey(publish, ({ web, hosted }) =>
  Effect.gen(function* () {
    const name = `${scope(hosted)}/greeter`;
    const app = yield* named(hosted, name);
    yield* openPublish(web, hosted, app);
    const listing = yield* web.checkpoint("listing");
    expect(listing).toContain("Your app’s listing");
    const preview = yield* web.checkpoint("listing-preview");
    expect(preview).toContain('region "Explore preview"');
    expect(preview).toContain("No description yet");
    expect(preview).toContain('list "What the listing includes"');
    for (const part of ["Icon", "Description", "README", "Screenshots"])
      expect(preview).toContain(part);
    expect(preview).toContain("None yet");
    expect(preview).not.toContain("Interactive preview");
    expect(preview).toContain('button "Copy listing prompt for your agent"');
    yield* web.act("publish it", (page) =>
      page.getByRole("dialog").getByRole("button", { name: "Publish", exact: true }).click(),
    );
    yield* web.act("see the answer", (page) =>
      page
        .getByRole("dialog")
        .getByRole("button", { name: "Done" })
        .or(page.getByRole("dialog").getByRole("alert"))
        .first()
        .waitFor(),
    );
    yield* web.checkpoint("published");
    if (hosted.host === undefined) return yield* Effect.die(new Error("not signed in"));
    const api = yield* hosted.host.api(HostedApi);
    const listed = yield* api.appManagement
      .published({ params: { organization: hosted.organization?.id ?? "" } })
      .pipe(Effect.orDie);
    expect(listed.map((entry) => entry.name)).toEqual([name]);
  }),
);

journey(fix, ({ web, hosted }) =>
  Effect.gen(function* () {
    const app = yield* named(hosted, undefined);
    yield* openPublish(web, hosted, app);
    const tree = yield* web.checkpoint("fix");
    expect(tree).toContain("Add a package name");
    expect(tree).not.toContain('button "Publish" [');
  }),
);

journey(otherScope, ({ web, hosted }) =>
  Effect.gen(function* () {
    const app = yield* named(hosted, "@someone-else.executor.community/greeter");
    yield* openPublish(web, hosted, app);
    const tree = yield* web.checkpoint("scope");
    expect(tree).toContain("Update the publishing scope");
  }),
);

journey(membersRefused, ({ web, hosted }) =>
  Effect.gen(function* () {
    const app = yield* named(hosted, `${scope(hosted)}/greeter`);
    yield* shareApp(hosted, app.id, { kind: "everyone" });
    const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
    yield* openSignedIn(web, member, appPath(hosted, app.id));
    yield* seeApp(web);
    yield* hoverDisabled(web, "Publish");
    const seen = yield* web.checkpoint("member");
    expect(seen).toContain("Only organization owners and admins can publish apps.");
  }),
);
