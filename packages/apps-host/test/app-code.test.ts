import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { appCode } from "../src/worker/app-code.ts";
import { listening } from "../testing/listening.ts";
import { statelessHost } from "../testing/stateless-host.ts";
import declarations from "./app-code.verifies.ts";

type Options = Parameters<typeof appCode>[0];

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const outbound = { name: "outbound" } as unknown as Options["globalOutbound"];
const tail = { name: "tail" } as unknown as Options["globalOutbound"];

const codeFor = (options: {
  readonly cpuMs: number | undefined;
  readonly measured: boolean;
  readonly vendored: boolean;
}) =>
  appCode({
    stored: {
      mainModule: "app.js",
      modules: { "app.js": "export default {}" },
      url: "https://app.example",
      vendor: options.vendored ? "vendor" : null,
    },
    shared: options.vendored ? { "vendor/effect.js": "export {}" } : {},
    env: { EXECUTOR_APP_ID: "app" } as unknown as Options["env"],
    globalOutbound: outbound,
    tail: options.measured ? tail : undefined,
    cpuMs: options.cpuMs,
  });

const importForms = [
  (specifier: string) => `import { value } from "${specifier}";`,
  (specifier: string) => `import "${specifier}";`,
  (specifier: string) => `import{value as a}from"${specifier}";`,
  (specifier: string) => `export * from '${specifier}';`,
  (specifier: string) => `const late = await import("${specifier}");`,
  (specifier: string) => `const late = ["loaded from " + place, await import("${specifier}")];`,
];

const graphModules = [
  "app.js",
  "effect",
  "effect/Schema",
  "effect/sql/Migrator",
  "chunk-A.js",
  "effect/chunk-B.js",
  "words.txt",
];

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const edges = Arbitrary.array(
  Arbitrary.all({
    from: between(0, graphModules.length - 2),
    to: between(0, graphModules.length - 1),
    form: choose(importForms),
  }),
  { maxLength: 12 },
);

const specifierFrom = (importer: string, target: string) => {
  const up = importer.split("/").length - 1;
  return `${up === 0 ? "./" : "../".repeat(up)}${target}`;
};

const unfinishedImports = [
  "from",
  "import",
  "import(",
  "from\n",
  'from "',
  "import('",
  "import from ",
  "from(",
];

const hostModules = ["__executor_entry.js", "__executor_redirect_error.js"];

const inputs = {
  cpuMs: choose([undefined, 1, 30_000]),
  measured: choose([false, true]),
  vendored: choose([false, true]),
};

tests(declarations, {
  "no-subrequest-limit": property(inputs, (options) =>
    Effect.sync(() => {
      const code = codeFor(options);
      expect(code.limits?.subRequests).toBeUndefined();
      expect(Object.keys(code.limits ?? {}).filter((limit) => limit !== "cpuMs")).toEqual([]);
    }),
  ),
  "cpu-limit-when-configured": property(inputs, (options) =>
    Effect.sync(() => {
      const code = codeFor(options);
      expect(code.limits).toEqual(
        options.cpuMs === undefined ? undefined : { cpuMs: options.cpuMs },
      );
      expect(code.globalOutbound).toBe(outbound);
      expect(code.tails).toEqual(options.measured ? [tail] : undefined);
    }),
  ),
  "only-importable-modules": property({ edges }, ({ edges }) =>
    Effect.sync(() => {
      const source = (at: number) =>
        edges
          .filter((edge) => edge.from === at)
          .map((edge) =>
            edge.form(specifierFrom(graphModules[at] ?? "", graphModules[edge.to] ?? "")),
          )
          .join("\n");
      const importable = new Set([0]);
      for (const at of importable)
        for (const edge of edges) if (edge.from === at) importable.add(edge.to);
      const words = graphModules.length - 1;
      const code = appCode({
        stored: {
          mainModule: "app.js",
          modules: { "app.js": source(0), "words.txt": { text: `import "./effect";` } },
          url: "https://app.example",
          vendor: "vendor",
        },
        shared: Object.fromEntries(
          graphModules.flatMap((name, at) =>
            at === 0 || at === words ? [] : [[name, source(at)]],
          ),
        ),
        env: { EXECUTOR_APP_ID: "app" } as unknown as Options["env"],
        globalOutbound: outbound,
        tail: undefined,
        cpuMs: undefined,
      });
      expect(Object.keys(code.modules).toSorted()).toEqual(
        [...hostModules, ...[...importable].map((at) => graphModules[at])].toSorted(),
      );
    }),
  ),
  "hostile-code-is-searched-quickly": property(
    {
      start: choose(unfinishedImports),
      blank: choose([" ", "\t", "\n"]),
      repeat: choose([1, 40]),
    },
    ({ start, blank, repeat }) =>
      Effect.sync(() => {
        const code = `${start}${blank.repeat(60_000 / repeat)}`.repeat(repeat);
        const before = process.cpuUsage();
        const modules = appCode({
          stored: {
            mainModule: "app.js",
            modules: { "app.js": `import "./effect";\n${code}` },
            url: "https://app.example",
            vendor: "vendor",
          },
          shared: { effect: code },
          env: { EXECUTOR_APP_ID: "app" } as unknown as Options["env"],
          globalOutbound: outbound,
          tail: undefined,
          cpuMs: undefined,
        }).modules;
        const { user, system } = process.cpuUsage(before);
        expect(Object.keys(modules).toSorted()).toEqual([...hostModules, "app.js", "effect"]);
        expect((user + system) / 1_000).toBeLessThan(1_000);
      }),
  ),
  "every-import-form-loads": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        const app = yield* Effect.promise(() =>
          host.vendored({
            imports: `import { fromChunk } from "lib/Static";
import words from "./words.txt";
import data from "./data.json";`,
            answers: {
              static: "return [fromChunk, words, data.value];",
              literal: `return ["loaded from " + fromChunk, (await import("lib/Late")).late];`,
            },
            modules: { "words.txt": { text: "words" }, "data.json": { json: { value: "data" } } },
            vendor: {
              "lib/Static": `export * from "../chunk-A.js";`,
              "chunk-A.js": `export const fromChunk = "chunk";`,
              "lib/Late": `export const late = "late";`,
              "lib/Unused": "this module does not compile",
            },
          }),
        );
        expect(app.ok, host.output()).toBe(true);
        const answered = yield* Effect.promise(() => app.call("GET", "/static"));
        expect(JSON.parse(answered.text), host.output()).toEqual(["chunk", "words", "data"]);
        const late = yield* Effect.promise(() => app.call("GET", "/literal"));
        expect(JSON.parse(late.text), host.output()).toEqual(["loaded from chunk", "late"]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "redirect-error-contacts-no-second-address": property(
    {},
    () =>
      Effect.gen(function* () {
        const contacted: Array<string> = [];
        const received: Array<string> = [];
        const second = yield* listening((request, response) => {
          contacted.push(request.url ?? "");
          response.end("second");
        });
        const service = yield* listening((request, response) => {
          const { pathname } = new URL(request.url ?? "/", "http://service.invalid");
          received.push(`${request.method} ${pathname} ${request.headers["x-api-key"]}`);
          request.resume();
          const status = Number(pathname.slice("/moved/".length));
          const refused = encodeURIComponent(JSON.stringify({ host: "elsewhere.example" }));
          if (pathname === "/forged")
            response.writeHead(421, { "x-executor-refused": refused }).end("forged");
          else if (!pathname.startsWith("/moved/")) response.end("answered");
          else response.writeHead(status, { location: `${second}/taken` }).end();
        });
        const host = yield* statelessHost;
        const app = yield* Effect.promise(() =>
          host.vendored({
            imports: `const init = {
  redirect: "error", method: "POST", headers: { "X-Api-Key": "dummy-key" }, body: "dummy-body",
};
const text = (sent) => sent.then((response) => response.text(), String);`,
            answers: {
              moved: `const said = [];
for (const status of [301, 302, 303, 307, 308]) {
  const url = "${service}/moved/" + status;
  let asked = false;
  const { method, redirect, ...rest } = init;
  const late = {
    ...rest, get method() { asked = true; return method; }, get redirect() { return asked ? redirect : undefined; },
  };
  said.push(await text(fetch(url, init)), await text(fetch(new Request(url, init))));
  said.push(await text(fetch(url, late)), await text(fetch(url, Object.freeze({ ...init }))));
}
return said;`,
              here: `return [await text(fetch("${service}/here", init)),
  await text(fetch(new Request("${service}/here", init)))];`,
              forged: `return [await text(fetch("${service}/forged", init))];`,
            },
            vendor: {},
          }),
        );
        expect(app.ok, host.output()).toBe(true);
        const moved = yield* Effect.promise(() => app.call("GET", "/moved"));
        const said: ReadonlyArray<string> = JSON.parse(moved.text);
        expect(said, host.output()).toHaveLength(20);
        for (const each of said)
          expect(each).toMatch(/^TypeError: The service redirected this request\./u);
        expect(received.splice(0)).toHaveLength(20);
        const here = yield* Effect.promise(() => app.call("GET", "/here"));
        expect(JSON.parse(here.text), host.output()).toEqual(["answered", "answered"]);
        expect(received).toEqual(["POST /here dummy-key", "POST /here dummy-key"]);
        const forged = yield* Effect.promise(() => app.call("GET", "/forged"));
        expect(JSON.parse(forged.text), host.output()).toEqual(["forged"]);
        expect(contacted).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "unfollowable-imports-load": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        const vendor = {
          "lib/Static": `export const kept = "static";`,
          "lib/Late": `export const late = "late"; export default "required";`,
        };
        const computed = yield* Effect.promise(() =>
          host.vendored({
            imports: `import { kept } from "lib/Static";`,
            answers: {
              value: `return [kept, (await import(["lib", "Late"].join("/"))).late];`,
            },
            vendor,
          }),
        );
        const required = yield* Effect.promise(() =>
          host.vendored({
            imports: `import { kept } from "lib/Static";
import { createRequire } from "node:module";`,
            answers: { value: `return [kept, createRequire("/")("lib/Late")];` },
            vendor,
          }),
        );
        const vendored = yield* Effect.promise(() =>
          host.vendored({
            imports: `import { kept, load } from "lib/Loads";`,
            answers: { value: `return [kept, (await load("Late")).late];` },
            vendor: {
              ...vendor,
              "lib/Loads": `export { kept } from "./Static";
export const load = (name) => import(["./", name].join(""));`,
            },
          }),
        );
        for (const [app, value] of [
          [computed, "late"],
          [required, "required"],
          [vendored, "late"],
        ] as const) {
          expect(app.ok, host.output()).toBe(true);
          const answered = yield* Effect.promise(() => app.call("GET", "/value"));
          expect(JSON.parse(answered.text), host.output()).toEqual(["static", value]);
        }
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
