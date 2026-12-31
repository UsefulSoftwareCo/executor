import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { desktopReleaseSource, fetchDesktopRelease } from "../src/contracts/desktop-download.ts";
import declarations from "./desktop-download.verifies.ts";

const source = desktopReleaseSource("2");
const tagList = `${source.repositoryApi}/git/matching-refs/tags/executor@2.`;
const betas = (core: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${core}-beta.${index}`);

const gitHub = Effect.acquireRelease(
  Effect.sync(() => {
    const before = { fetch: globalThis.fetch, sessionStorage: globalThis.sessionStorage };
    const stored = new Map<string, string>();
    const state = { versions: [] as readonly string[], unpublished: "", requests: 0 };
    const answer = (body: unknown, status = 200) => Response.json(body, { status });
    Object.assign(globalThis, {
      sessionStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
      fetch: async (url: string) => {
        state.requests += 1;
        if (url === tagList)
          return answer(
            state.versions.map((version) => ({ ref: `refs/tags/executor@${version}` })),
          );
        const tag = decodeURIComponent(url.slice(`${source.repositoryApi}/releases/tags/`.length));
        const version = tag.replace("executor@", "");
        return state.versions.includes(version) && version !== state.unpublished
          ? answer({ tag_name: tag, draft: false, assets: [] })
          : answer({ message: "Not Found" }, 404);
      },
    });
    const age = (minutes: number) => {
      for (const [key, value] of stored) {
        const entry = JSON.parse(value) as { savedAt: number };
        stored.set(key, JSON.stringify({ ...entry, savedAt: entry.savedAt - minutes * 60_000 }));
      }
    };
    return { before, state, age, forget: () => stored.clear() };
  }),
  ({ before }) => Effect.sync(() => Object.assign(globalThis, before)),
);

tests(declarations, {
  "stable-before-previews": property(
    {},
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { state, age, forget } = yield* gitHub;
          const load = Effect.promise(() => fetchDesktopRelease(source)).pipe(
            Effect.map((release) => release?.tag),
          );
          const offered = (versions: readonly string[], unpublished = "") => {
            forget();
            Object.assign(state, { versions, unpublished, requests: 0 });
            return load;
          };
          const before = betas("2.0.0", 122);
          expect(yield* offered(before)).toBe("executor@2.0.0-beta.121");
          expect(state.requests).toBe(2);
          state.versions = [...before, "2.0.1"];
          age(59);
          expect(yield* load).toBe("executor@2.0.0-beta.121");
          expect(state.requests).toBe(2);
          age(2);
          expect(yield* load).toBe("executor@2.0.1");
          expect(yield* offered([...before, "2.0.1", ...betas("2.1.0", 3)])).toBe("executor@2.0.1");
          expect(yield* offered([...betas("2.1.0", 250), "2.0.10", "2.0.9", ...before])).toBe(
            "executor@2.0.10",
          );
          expect(yield* offered([...before, "2.0.1", "2.0.2"], "2.0.2")).toBe("executor@2.0.1");
          expect(yield* offered(["1.6.14", ...before, "1.7.0"])).toBe("executor@2.0.0-beta.121");
          expect(yield* offered(["1.6.14"])).toBeUndefined();
        }),
      ),
    { runs: 1 },
  ),
});
