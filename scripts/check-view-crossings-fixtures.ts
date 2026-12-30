export interface Fixture {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly crossings: Readonly<Record<string, ReadonlyArray<string>>>;
}

const lines = (...text: ReadonlyArray<string>) => text.map((line) => `${line}\n`).join("");

const executor = lines(
  "export interface AppView { readonly view: true }",
  "export interface Executor { readonly executor: true }",
  "export const viewAsExecutor = (view: AppView): Executor => view as unknown as Executor;",
);

export const fixtures: ReadonlyArray<Fixture> = [
  {
    name: "a direct import, called once",
    files: {
      "executor.ts": executor,
      "server.ts": lines(
        'import { viewAsExecutor, type AppView } from "./executor.ts";',
        "export const seen = (view: AppView) => viewAsExecutor(view);",
      ),
    },
    crossings: { "server.ts": ["none"] },
  },
  {
    name: "an import under another name, at a second boundary",
    files: {
      "executor.ts": executor,
      "server.ts": lines(
        'import { viewAsExecutor, viewAsExecutor as asExecutor, type AppView } from "./executor.ts";',
        "export const seen = (view: AppView) => viewAsExecutor(view);",
        "export const again = (view: AppView) => asExecutor(view);",
      ),
    },
    crossings: { "server.ts": ["none", "none"] },
  },
  {
    name: "a renamed re-export and an export star, used through a namespace and passed as a value",
    files: {
      "executor.ts": executor,
      "portable.ts": lines('export { viewAsExecutor as crossing } from "./executor.ts";'),
      "index.ts": lines('export * from "./portable.ts";'),
      "server.ts": lines(
        'import * as host from "./index.ts";',
        'import type { AppView } from "./executor.ts";',
        "export const seen = (view: AppView) => host.crossing(view);",
        "export const all = (views: ReadonlyArray<AppView>) => views.map(host.crossing);",
      ),
    },
    crossings: { "server.ts": ["none", "none"] },
  },
  {
    name: "a crossing under each branch of a setting, and one inside an if",
    files: {
      "executor.ts": executor,
      "server.ts": lines(
        'import { viewAsExecutor, type AppView, type Executor } from "./executor.ts";',
        "export const on = (enabled: boolean, view: AppView, executor: Executor) =>",
        "  enabled ? viewAsExecutor(view) : executor;",
        "export const off = (missing: undefined | AppView, executor: Executor) =>",
        "  missing === undefined ? executor : viewAsExecutor(missing);",
        "export const checked = (enabled: boolean, view: AppView) => {",
        "  if (enabled) return viewAsExecutor(view);",
        "  return undefined;",
        "};",
      ),
    },
    crossings: { "server.ts": ["enabled ?", "missing === undefined :", "enabled ?"] },
  },
  {
    name: "a shorthand reference and an explicit property value, ignoring the property name",
    files: {
      "executor.ts": executor,
      "server.ts": lines(
        'import { viewAsExecutor } from "./executor.ts";',
        "export const shorthand = { viewAsExecutor };",
        "export const explicit = { viewAsExecutor: viewAsExecutor };",
      ),
    },
    crossings: { "server.ts": ["none", "none"] },
  },
  {
    name: "a local function of the same name",
    files: {
      "executor.ts": executor,
      "server.ts": lines(
        "const viewAsExecutor = (value: number) => value;",
        "export const seen = viewAsExecutor(1);",
      ),
    },
    crossings: {},
  },
];
