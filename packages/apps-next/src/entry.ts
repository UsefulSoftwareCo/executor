/**
 * The source of a new-format app's bundle entry: the one module the build
 * step bundles. The platform's build and `testing/build.ts` both call this, so
 * the entry cannot drift from the runtime. No runtime imports: callable from
 * Node and from inside workerd.
 *
 * The app's module is read for its `app` export alone (`appFrom`). The entry
 * exports what the contract names: `App` (the Durable Object class) and a
 * default `WorkerEntrypoint` (`describe()`).
 */
export interface EntryOptions {
  /** File names in the app's `migrations/` folder (`0001_name.sql` or `.ts`); others are ignored. */
  readonly migrations: ReadonlyArray<string>;
  /** The version of `apps` the app is built with. */
  readonly appsVersion: string;
  /** The version of `effect` bundled with the app. */
  readonly effectVersion: string;
  /** The app's server module, relative to the app's root. Default `./index.ts`. */
  readonly appModule?: string | undefined;
  /** Where `apps/runtime` resolves from. Default `apps/runtime`. */
  readonly runtimeModule?: string | undefined;
  /** Runtime options passed to `makeApp`, as JSON. */
  readonly runtimeOptions?: Readonly<Record<string, unknown>> | undefined;
}

const migrationFile = /^(\d+)_([\w-]+)\.(sql|ts)$/u;

export const entrySource = (options: EntryOptions): string => {
  const files = options.migrations.filter((file) => migrationFile.test(file)).sort();
  const imports: Array<string> = [];
  const entries: Array<string> = [];
  files.forEach((file, i) => {
    const key = JSON.stringify(file.replace(/\.(sql|ts)$/u, ""));
    imports.push(`import migration${i} from ${JSON.stringify(`./migrations/${file}`)}`);
    entries.push(
      file.endsWith(".sql") ? `${key}: sqlMigration(migration${i})` : `${key}: migration${i}`,
    );
  });
  const build = `{ migrations: { ${entries.join(", ")} }, appsVersion: ${JSON.stringify(options.appsVersion)}, effectVersion: ${JSON.stringify(options.effectVersion)} }`;
  return [
    `import * as appModule from ${JSON.stringify(options.appModule ?? "./index.ts")}`,
    `import { appFrom, makeApp, makeEntrypoint, sqlMigration } from ${JSON.stringify(options.runtimeModule ?? "apps/runtime")}`,
    ...imports,
    `const app = appFrom(appModule)`,
    `const build = ${build}`,
    `export const App = makeApp(app, build${options.runtimeOptions === undefined ? "" : `, ${JSON.stringify(options.runtimeOptions)}`})`,
    `export default makeEntrypoint(app, build)`,
    "",
  ].join("\n");
};
