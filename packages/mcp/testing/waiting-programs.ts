import type { AppId, AppSlug, ToolName } from "@executor-js/sdk/core";
import { Deferred, Effect } from "effect";
import { memoryInUse } from "./held-input.ts";
import { accounts, notesSession, version } from "./notes-session.ts";

const appNamed = (at: number) => ({
  id: `app_${at}` as AppId,
  slug: `app-${at}` as AppSlug,
  name: `App ${at}`,
  activeVersion: version,
});

export const programsWaiting = (programs: number, apps: number) =>
  Effect.gen(function* () {
    const everyone = yield* Deferred.make<void>();
    const go = yield* Deferred.make<void>();
    const seen = { waiting: 0, before: 0, listed: new Map<string, number>() };
    const all = Array.from({ length: apps }, (_, at) => appNamed(at));
    const { call } = yield* notesSession(
      {
        listApps: () => Effect.succeed(all),
        hintAppBySlug: () => Effect.undefined,
        listTools: ({ app }) =>
          Effect.sync(() => {
            seen.listed.set(app, (seen.listed.get(app) ?? 0) + 1);
            return {
              version,
              accounts,
              routers: [],
              items: [
                {
                  name: "read" as ToolName,
                  description: "Read",
                  inputSchema: {},
                  readOnly: true,
                  app,
                  version,
                },
              ],
            };
          }),
        callTool: () =>
          Effect.gen(function* () {
            if (seen.before === 0) return { status: "completed" as const, value: 1 };
            seen.waiting += 1;
            if (seen.waiting === programs) yield* Deferred.succeed(everyone, undefined);
            yield* Deferred.await(go);
            return { status: "completed" as const, value: 1 };
          }),
        resumeInvocation: () => Effect.die("nothing here asks for approval"),
      },
      "model",
    );
    const code = `const app = tools["app-1"];
const first = await app.read({});
const [second, third] = await Promise.all([app.read({}), tools["app-1"].read({})]);
return "sum " + (first + second + third) + " of " + Object.keys(tools).length;`;
    yield* call("execute", { code });
    seen.listed.clear();
    seen.before = yield* memoryInUse;
    const answers = Promise.all(
      Array.from({ length: programs }, () => Effect.runPromise(call("execute", { code }))),
    );
    yield* Deferred.await(everyone);
    const each = ((yield* memoryInUse) - seen.before) / programs;
    yield* Deferred.succeed(go, undefined);
    return { each, answers: yield* Effect.promise(() => answers), listed: [...seen.listed] };
  }).pipe(Effect.scoped);
