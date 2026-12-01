import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FetchHttpClient } from "effect/http";
import { githubStandIn, skillsApp, wellKnownStandIn } from "../support/skills-app.ts";

const Bundled = Schema.Struct({ bytes: Schema.Number, skillsPartBytes: Schema.Number });

const reads = (received: ReadonlyArray<{ readonly path: string }>) => ({
  commits: received.filter((entry) => entry.path.includes("/commits/")).length,
  trees: received.filter((entry) => entry.path.includes("/git/trees/")).length,
  blobs: received.filter((entry) => entry.path.includes("/git/blobs/")).length,
});

layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer), { excludeTestServices: true })(
  "Skills.github in an app",
  (it) => {
    it.effect(
      "an app with no tools serves a repository's skills, each file verified by its digest",
      () =>
        Effect.gen(function* () {
          const github = yield* githubStandIn();
          const app = yield* skillsApp(github, "public");
          const ada = yield* app.as("ada");
          expect(ada.supported).toBe(true);
          const listing = yield* ada.list;
          expect(listing.skills.map((skill) => skill.uri).sort()).toEqual([
            "skill://refunds/SKILL.md",
            "skill://triage/SKILL.md",
          ]);
          const refunds = listing.skills.find((skill) => skill.uri === "skill://refunds/SKILL.md");
          if (refunds === undefined) return yield* Effect.die(new Error("refunds is not listed"));
          expect(refunds.frontmatter?.["description"]).toBe(
            "Process refunds with the billing tools",
          );
          const policy = yield* ada.file(refunds, "references/policy.md");
          expect(JSON.stringify(policy)).toContain("Refunds above 500 need a manager.");
          const got = yield* ada.get("skill://triage/SKILL.md");
          expect(got.skill.uri).toBe("skill://triage/SKILL.md");
          expect(yield* app.logged).toContain("Left out a catalog skill");
          expect((yield* ada.tools).tools).toEqual([]);
        }).pipe(Effect.scoped),
    );

    it.effect("an unchanged commit is read from GitHub once; a new commit is read once more", () =>
      Effect.gen(function* () {
        const github = yield* githubStandIn();
        const app = yield* skillsApp(github, "public");
        const ada = yield* app.as("ada");
        yield* ada.list;
        const first = reads(yield* github.received);
        expect(first.trees).toBe(1);
        expect(first.blobs, "the four files under skills/, and not README.md").toBe(4);
        yield* github.forget;
        yield* ada.list;
        yield* ada.get("skill://refunds/SKILL.md");
        expect(reads(yield* github.received)).toEqual({ commits: 2, trees: 0, blobs: 0 });
        yield* github.forget;
        yield* github.commit({
          "skills/triage/SKILL.md":
            "---\nname: triage\ndescription: Triage a new issue, now with severity\n---\n\nSet a severity.\n",
        });
        const changed = yield* ada.list;
        expect(changed.skills.map((skill) => skill.uri)).toEqual(["skill://triage/SKILL.md"]);
        expect(changed.skills[0]?.frontmatter?.["description"]).toBe(
          "Triage a new issue, now with severity",
        );
        expect(reads(yield* github.received)).toEqual({ commits: 1, trees: 1, blobs: 1 });
      }).pipe(Effect.scoped),
    );

    it.effect("a private repository is read with the member's linked account", () =>
      Effect.gen(function* () {
        const github = yield* githubStandIn({ token: "member-token" });
        const app = yield* skillsApp(github, "private", { "github:ada": "member-token" });
        const ada = yield* app.as("ada");
        const listing = yield* ada.list;
        expect(listing.skills).toHaveLength(2);
        const sent = yield* github.received;
        expect(sent.every((entry) => entry.authorization === "Bearer member-token")).toBe(true);
        const carl = yield* app.as("carl");
        const refused = yield* Effect.result(carl.list);
        expect(refused._tag).toBe("Failure");
      }).pipe(Effect.scoped),
    );

    it.effect(
      "a failing source fails the skills request alone, and the app's tools keep working, beside connect for the github account the app declares and the member has not linked, which the failure does not add",
      () =>
        Effect.gen(function* () {
          const github = yield* githubStandIn();
          const app = yield* skillsApp(github, "with-tools");
          const ada = yield* app.as("ada");
          const named = Effect.map(ada.tools, (listed) =>
            listed.tools.map((tool) => tool.name).toSorted(),
          );
          expect(yield* named, "connect is listed before any source fails").toEqual([
            "connect",
            "note",
          ]);
          yield* github.failWith(503);
          const failed = yield* Effect.result(ada.list);
          expect(failed._tag).toBe("Failure");
          expect(JSON.stringify(failed)).not.toContain("down");
          expect(yield* named, "and the failure lists nothing more").toEqual(["connect", "note"]);
          const linking = yield* ada.call("connect", {});
          expect(
            linking.structuredContent,
            "connect names the declared account and the link where the member links it",
          ).toMatchObject({ account: "github", url: expect.stringMatching(/^https?:\/\//u) });
          const noted = yield* ada.call("note", { text: "hi" });
          expect(noted.structuredContent).toBe("noted: hi");
          yield* github.failWith(null);
          expect((yield* ada.list).skills).toHaveLength(2);
        }).pipe(Effect.scoped),
    );
    it.effect(
      "a member who linked the app's github account is listed no connect, even while a source fails",
      () =>
        Effect.gen(function* () {
          const github = yield* githubStandIn();
          const app = yield* skillsApp(github, "with-tools", { "github:ada": "member-token" });
          const ada = yield* app.as("ada");
          yield* github.failWith(503);
          expect((yield* ada.tools).tools.map((tool) => tool.name)).toEqual(["note"]);
        }).pipe(Effect.scoped),
    );
    it.effect("a request Effect refuses reads nothing from GitHub", () =>
      Effect.gen(function* () {
        const github = yield* githubStandIn();
        const app = yield* skillsApp(github, "public");
        const refused = {
          plainText: yield* app.raw({
            "content-type": "text/plain",
            accept: "application/json, text/event-stream",
          }),
          jsonOnly: yield* app.raw({ accept: "application/json" }),
          foreignOrigin: yield* app.raw({
            accept: "application/json, text/event-stream",
            origin: "https://elsewhere.example.test",
          }),
        };
        expect(refused).toEqual({ plainText: 415, jsonOnly: 406, foreignOrigin: 403 });
        expect(yield* github.received).toEqual([]);
        const ada = yield* app.as("ada");
        expect((yield* ada.list).skills).toHaveLength(2);
        expect(reads(yield* github.received).trees).toBe(1);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "a 1.5 MB file is kept in pieces and served whole from the store; a skill with a file over 2 MB is left out",
      () =>
        Effect.gen(function* () {
          const github = yield* githubStandIn();
          const app = yield* skillsApp(github, "public");
          const large = Array.from({ length: 1_500_000 / 50 }, (_, line) =>
            `line ${String(line).padStart(8, "0")} of the reference data......\n`.slice(0, 50),
          ).join("");
          yield* github.commit({
            "skills/data/SKILL.md":
              "---\nname: data\ndescription: Reference data\n---\n\nSee references/data.txt.\n",
            "skills/data/references/data.txt": large,
            "skills/huge/SKILL.md": "---\nname: huge\ndescription: Too big\n---\n",
            "skills/huge/huge.txt": "x".repeat(2_500_000),
          });
          const ada = yield* app.as("ada");
          const first = yield* ada.list;
          expect(first.skills.map((skill) => skill.uri)).toEqual(["skill://data/SKILL.md"]);
          expect(yield* app.logged).toContain(
            "its file huge.txt has 2500000 bytes, over the limit of 2000000",
          );
          yield* github.forget;
          const again = yield* ada.list;
          expect(reads(yield* github.received)).toEqual({ commits: 1, trees: 0, blobs: 0 });
          const data = again.skills[0];
          if (data === undefined) return yield* Effect.die(new Error("data is not listed"));
          const file = yield* ada.file(data, "references/data.txt");
          expect(JSON.stringify(file).length).toBeGreaterThan(1_500_000);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "a skill the app registers itself keeps its URI over a repository's skill of the same name",
      () =>
        Effect.gen(function* () {
          const github = yield* githubStandIn();
          const app = yield* skillsApp(github, "with-recorded");
          const ada = yield* app.as("ada");
          const listing = yield* ada.list;
          expect(listing.skills.map((skill) => skill.uri).sort()).toEqual([
            "skill://refunds/SKILL.md",
            "skill://triage/SKILL.md",
          ]);
          const triage = listing.skills.find((skill) => skill.uri === "skill://triage/SKILL.md");
          expect(triage?.frontmatter?.["description"]).toBe("The app's own triage");
          expect(yield* app.logged).toContain(
            "Left out a catalog skill: Skill skill://triage/SKILL.md",
          );
        }).pipe(Effect.scoped),
    );
    it.effect("an app that does not import apps/skills carries none of it", () =>
      Effect.gen(function* () {
        const measured = (app: string) =>
          Effect.gen(function* () {
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            const text = yield* spawner.string(
              ChildProcess.make("bun", ["packages/apps-next/testing/skills/bundle.ts", app]),
            );
            return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Bundled))(text.trim());
          }).pipe(Effect.orDie);
        expect((yield* measured("plain-app")).skillsPartBytes).toBe(0);
        expect((yield* measured("skills-app")).skillsPartBytes).toBeGreaterThan(0);
      }),
    );
    it.effect(
      "a published index with versions is read once and kept; a changed version is read again",
      () =>
        Effect.gen(function* () {
          const site = yield* wellKnownStandIn;
          const app = yield* skillsApp(site, "well-known");
          const ada = yield* app.as("ada");
          const listing = yield* ada.list;
          expect(listing.skills.map((skill) => skill.uri).sort()).toEqual([
            "skill://refunds/SKILL.md",
            "skill://triage/SKILL.md",
          ]);
          const refunds = listing.skills.find((skill) => skill.uri === "skill://refunds/SKILL.md");
          if (refunds === undefined) return yield* Effect.die(new Error("refunds is not listed"));
          expect(JSON.stringify(yield* ada.file(refunds, "references/policy.md"))).toContain(
            "Refunds above 500 need a manager.",
          );
          yield* site.forget;
          yield* ada.list;
          yield* ada.get("skill://triage/SKILL.md");
          expect(yield* site.received, "the index alone, once per request").toEqual([
            "/.well-known/agent-skills/index.json",
            "/.well-known/agent-skills/index.json",
          ]);
          yield* site.publishTriage(
            "---\nname: triage\ndescription: Triage, second edition\n---\n\nLabel it.\n",
          );
          const changed = yield* ada.get("skill://triage/SKILL.md");
          expect(changed.skill.frontmatter?.["description"]).toBe("Triage, second edition");
        }).pipe(Effect.scoped),
    );

    it.effect(
      "a publication that changes between naming the index and reading its files is never kept under the earlier name",
      () =>
        Effect.gen(function* () {
          const site = yield* wellKnownStandIn;
          const app = yield* skillsApp(site, "well-known");
          const ada = yield* app.as("ada");
          const first = "---\nname: triage\ndescription: Triage a new issue\n---\n\nLabel it.\n";
          yield* site.publishTriageAfterNextIndex(
            "---\nname: triage\ndescription: Triage, the next edition\n---\n\nLabel it twice.\n",
          );
          yield* Effect.result(ada.list);
          yield* site.publishTriage(first, 1);
          const back = yield* ada.get("skill://triage/SKILL.md");
          expect(
            back.skill.frontmatter?.["description"],
            "back on the first publication, its own files are served, not the next one's",
          ).toBe("Triage a new issue");
        }).pipe(Effect.scoped),
    );

    it.effect("an index without versions is read in full on every request", () =>
      Effect.gen(function* () {
        const site = yield* wellKnownStandIn;
        yield* site.versioned(false);
        const app = yield* skillsApp(site, "well-known");
        const ada = yield* app.as("ada");
        yield* ada.list;
        yield* site.forget;
        yield* ada.list;
        const files = (yield* site.received).filter((path) => !path.endsWith("index.json"));
        expect(files).toHaveLength(3);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "an index that changes while it is read is refused, and so is an entry whose path leaves its skill",
      () =>
        Effect.gen(function* () {
          const site = yield* wellKnownStandIn;
          const app = yield* skillsApp(site, "well-known");
          const ada = yield* app.as("ada");
          yield* site.changeDuringRead(true);
          const changing = yield* Effect.result(ada.list);
          expect(changing._tag).toBe("Failure");
          yield* site.changeDuringRead(false);
          expect((yield* ada.list).skills).toHaveLength(2);
          yield* site.escaping(true);
          const escaping = yield* Effect.result(ada.list);
          expect(escaping._tag).toBe("Failure");
          expect(
            (yield* site.received).filter((path) => path.includes("sneaky") || path.includes("..")),
          ).toEqual([]);
        }).pipe(Effect.scoped),
    );
    it.effect(
      "two members on one private repository each read the skills their own token sees, and nothing of one reaches the other",
      () =>
        Effect.gen(function* () {
          const github = yield* githubStandIn({ tokens: { "token-a": "ada", "token-b": "bea" } });
          const app = yield* skillsApp(github, "private", {
            "github:ada": "token-a",
            "github:bea": "token-b",
          });
          const ada = yield* app.as("ada");
          const bea = yield* app.as("bea");
          const adaUris = (yield* ada.list).skills.map((skill) => skill.uri).sort();
          const beaUris = (yield* bea.list).skills.map((skill) => skill.uri).sort();
          expect(adaUris).toEqual([
            "skill://ada-only/SKILL.md",
            "skill://refunds/SKILL.md",
            "skill://triage/SKILL.md",
          ]);
          expect(beaUris).toEqual([
            "skill://bea-only/SKILL.md",
            "skill://refunds/SKILL.md",
            "skill://triage/SKILL.md",
          ]);
          const crossed = yield* Effect.result(bea.get("skill://ada-only/SKILL.md"));
          expect(crossed._tag, "bea cannot get ada's private skill").toBe("Failure");
          expect(JSON.stringify(yield* bea.list)).not.toContain("Private to ada");
          yield* github.forget;
          yield* ada.list;
          yield* bea.list;
          expect(reads(yield* github.received), "each member's copy is kept apart").toEqual({
            commits: 2,
            trees: 0,
            blobs: 0,
          });
        }).pipe(Effect.scoped),
    );
  },
);
