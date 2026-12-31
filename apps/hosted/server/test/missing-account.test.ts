import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  type Connection,
  executeSearchDatabase,
  executeSearchHost,
} from "../testing/execute-search.ts";
import declarations from "./missing-account.verifies.ts";

const noticesIn = (
  unavailable: ReadonlyArray<{ readonly name: string; readonly reason: string }>,
) => unavailable.map(({ name, reason }) => ({ name, code: JSON.parse(reason).code }));

tests(declarations, {
  "an-app-out-of-reach-is-never-named": property(
    { apps: Schema.Literals([2, 3]) },
    ({ apps }) =>
      Effect.forEach(["private to someone else", "left out of the connection"], (kept) =>
        Effect.gen(function* () {
          const host = yield* executeSearchHost(apps, [
            { name: "zebra open", requirement: "mailbox", listsTools: false },
            { name: "zebra vault", requirement: "safe", listsTools: false },
            { name: "zebra shelf", requirement: "drawer", listsTools: true },
          ]);
          if (kept === "private to someone else") yield* host.unshare(apps + 1);
          const allowed =
            kept === "left out of the connection"
              ? ({
                  apps: Array.from({ length: apps + 1 }, (_, index) => index),
                  accounts: "all",
                } as const)
              : undefined;
          const asked = (slug: string, connection: Connection | undefined = allowed) =>
            Effect.gen(function* () {
              const path = `tools["${slug}"].find`;
              const answers = [
                yield* host.call("search", { query: slug.replace("-", " ") }, connection),
                yield* host.call("search", { namespace: slug }, connection),
                yield* host.call("describe", { paths: [path] }, connection),
                yield* host.call("call", { calls: { path, input: {} } }, connection),
                yield* host.call("execute", { code: `return await ${path}({})` }, connection),
              ];
              return answers.map(({ result }) =>
                JSON.stringify(result.structuredContent)
                  .replaceAll(slug, "asked")
                  .replace(/[0-9a-f]{32}/gu, "reference")
                  .replace(/"durationMs":\d+/gu, ""),
              );
            });

          const outOfReach = yield* asked("zebra-vault");
          expect(outOfReach.join()).not.toMatch(new RegExp(`safe|app_${apps + 1}`, "u"));
          expect(outOfReach).toEqual(yield* asked("zebra-nowhere"));
          for (const answer of yield* asked("zebra-open")) {
            expect(answer).toContain("AppAccountRequired");
            expect(answer).toContain("mailbox");
          }

          const limited = { apps: [apps, apps + 2], accounts: "all", tools: ["other"] } as const;
          for (const answer of yield* asked("zebra-shelf", limited))
            expect(answer).not.toMatch(/drawer/u);
          const [byWords, byApp, described, ...calls] = yield* asked("zebra-open", limited);
          for (const answer of [byWords, byApp, described])
            expect(answer).toContain("AppAccountRequired");
          for (const answer of calls) expect(answer).toContain("GrantForbidden");

          const linked = yield* host.call("search", { query: "notes 1" });
          expect(JSON.stringify(linked.result)).toContain("acc_ada");
          const withoutIt = yield* host.call(
            "search",
            { query: "notes 1" },
            { apps: [1], accounts: "none" },
          );
          expect(noticesIn(withoutIt.result.structuredContent.unavailableApps)).toEqual([
            { name: "notes 1", code: "AppAccountRequired" },
          ]);
          expect(JSON.stringify(withoutIt.result)).not.toMatch(/acc_ada|Ada/u);
        }).pipe(Effect.provide(executeSearchDatabase)),
      ),
    { runs: 1 },
  ),
  "many-unlinked-apps-stay-quiet": property(
    { unlinked: Schema.Literals([5, 12]) },
    ({ unlinked }) =>
      Effect.gen(function* () {
        const names = Array.from({ length: unlinked }, (_, index) => `zebra mail ${index}`);
        const host = yield* executeSearchHost(2, [
          { name: "zebra public", requirement: "extra", listsTools: true },
          ...names.map((name) => ({ name, requirement: "mailbox", listsTools: false })),
        ]);
        const search = (query: string) =>
          Effect.map(host.call("search", { query }), ({ result, statements }) => ({
            found: result.structuredContent.items.map(
              ({ path }: { readonly path: string }) => path,
            ),
            notices: noticesIn(result.structuredContent.unavailableApps),
            statements: statements.length,
          }));
        yield* search("find");

        const unrelated = yield* search("find");
        expect(unrelated.found).toHaveLength(3);
        expect(unrelated.notices).toEqual([]);

        const several = yield* search("find mail");
        expect(several.found).toHaveLength(3);
        expect(several.notices).toHaveLength(3);
        for (const { name, code } of several.notices) {
          expect(names).toContain(name);
          expect(code).toBe("AppAccountRequired");
        }
        expect(several.statements).toBe(unrelated.statements + 1);

        expect((yield* search("zebra mail 4")).notices).toEqual([
          { name: "zebra mail 4", code: "AppAccountRequired" },
        ]);
        expect((yield* search("zebra public")).notices).toEqual([]);
      }).pipe(Effect.provide(executeSearchDatabase)),
    { runs: 1 },
  ),
});
