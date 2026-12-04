export interface Fixture {
  readonly name: string;
  readonly rule: string;
  readonly source: string;
  readonly reports: number;
}

const lines = (...text: ReadonlyArray<string>) => text.map((line) => `${line}\n`).join("");

export const fixtures: ReadonlyArray<Fixture> = [
  {
    name: "a file URL's pathname read where it is made",
    rule: "executor/no-file-url-pathname",
    source: lines('export const dir = new URL(".", import.meta.url).pathname;'),
    reports: 1,
  },
  {
    name: "a file URL bound to a const, its pathname read later",
    rule: "executor/no-file-url-pathname",
    source: lines(
      'const here = new URL(".", import.meta.url);',
      "export const dir = here.pathname;",
    ),
    reports: 1,
  },
  {
    name: "a file URL passed through two consts inside a function",
    rule: "executor/no-file-url-pathname",
    source: lines(
      "export const dir = () => {",
      '  const here = new URL("../", import.meta.url);',
      "  const again = here;",
      "  return again.pathname;",
      "};",
    ),
    reports: 1,
  },
  {
    name: "a const URL of a web address",
    rule: "executor/no-file-url-pathname",
    source: lines(
      'const site = new URL("https://example.com/a");',
      "export const path = site.pathname;",
    ),
    reports: 0,
  },
  {
    name: "a let bound to a file URL, which may be reassigned",
    rule: "executor/no-file-url-pathname",
    source: lines(
      'let here = new URL(".", import.meta.url);',
      'here = new URL("https://example.com/");',
      "export const path = here.pathname;",
    ),
    reports: 0,
  },
  {
    name: "a shared view prop named isCloud",
    rule: "executor/no-product-branch-flag",
    source: lines("export const Header = ({ isCloud }: { isCloud: boolean }) => isCloud;"),
    reports: 3,
  },
  {
    name: "a shared view prop named action",
    rule: "executor/no-product-branch-flag",
    source: lines("export const Header = ({ action }: { action?: string }) => action;"),
    reports: 0,
  },
  {
    name: "a value import of createExecutor from @executor-js/sdk",
    rule: "executor/no-sdk-promise-import",
    source: lines(
      'import { createExecutor } from "@executor-js/sdk";',
      "export { createExecutor };",
    ),
    reports: 1,
  },
  {
    name: "a type-only import from @executor-js/sdk",
    rule: "executor/no-sdk-promise-import",
    source: lines('import type { App } from "@executor-js/sdk";', "export type Entry = App;"),
    reports: 0,
  },
  {
    name: "a core import of createExecutor from @executor-js/sdk/core",
    rule: "executor/no-sdk-promise-import",
    source: lines(
      'import { createExecutor } from "@executor-js/sdk/core";',
      "export { createExecutor };",
    ),
    reports: 0,
  },
  {
    name: "a demo app importing effect",
    rule: "executor/no-effect-in-author-apps",
    source: lines('import { Schema } from "effect";', "export const S = Schema.String;"),
    reports: 1,
  },
  {
    name: "a demo app importing apps",
    rule: "executor/no-effect-in-author-apps",
    source: lines('import { string } from "apps";', "export const S = string();"),
    reports: 0,
  },
];
