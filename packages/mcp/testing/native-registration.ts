import { Effect, Fiber, Scheduler } from "effect";
import type { NativeApp } from "../src/contracts/backend.ts";
import { notesSession } from "./notes-session.ts";

const pages = ["open", "edit"] as const;
const withPages = (slug: string): NativeApp => ({
  app: slug,
  slug,
  version: "1",
  tools: pages.map((name) => ({
    name,
    description: `Shows the ${name} page`,
    inputSchema: { type: "object" },
    readOnly: true,
    ui: { resourceUri: `ui://${name}` },
  })),
});

export const stoppedLists = Effect.gen(function* () {
  let app = withPages("none");
  let stopAfter = 0;
  let stepsLeft = 0;
  const unused = Effect.die("not used by this test");
  const session = yield* notesSession(
    {
      callTool: () => unused,
      resumeInvocation: () => unused,
      nativeApps: {
        declared: Effect.sync(() => {
          stepsLeft = stopAfter;
          return stopAfter === 0 ? [] : [app];
        }),
        visible: Effect.sync(() => new Set(app.tools.map(({ name }) => `${app.slug}.${name}`))),
        readPage: ({ slug, uri }) =>
          Effect.succeed({ contents: [{ uri, text: `${slug} shows ${uri}` }] }),
        served: Effect.succeed([]),
        resources: Effect.succeed([]),
        resourceTemplates: Effect.succeed([]),
        prompts: Effect.succeed([]),
        readResource: () => unused,
        getPrompt: () => unused,
        complete: () => unused,
      },
    },
    "model",
  );
  let list: Fiber.Fiber<unknown> | undefined;
  class Stopping extends Scheduler.MixedScheduler {
    override shouldYield() {
      if (stepsLeft > 0 && --stepsLeft === 0) list?.interruptUnsafe();
      return false;
    }
  }
  const stopped = (steps: number) =>
    Effect.gen(function* () {
      app = withPages(`app-${steps}`);
      stopAfter = steps;
      list = yield* session.list.pipe(
        Effect.provideService(Scheduler.Scheduler, new Stopping()),
        Effect.forkChild,
      );
      yield* Fiber.await(list);
      stopAfter = 0;
      const listed = yield* session.list;
      const read = yield* Effect.forEach(pages, (name) =>
        session.read(`ui://${app.slug}/${encodeURIComponent(`ui://${name}`)}`),
      );
      return {
        tools: pages.filter((name) => listed.includes(`"${app.slug}.${name}"`)),
        pages: pages.filter((name, index) =>
          read[index]?.includes(`${app.slug} shows ui://${name}`),
        ),
      };
    });
  return { stopped, whole: { tools: pages, pages }, nothing: { tools: [], pages: [] } };
});
