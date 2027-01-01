import { readFileSync, writeFileSync } from "node:fs";

const [, , input = "", output = ""] = process.argv;
const { cli, modules } = JSON.parse(readFileSync(input, "utf8")) as {
  readonly cli?: { readonly chunk: string; readonly executable: string };
  readonly modules: Readonly<Record<string, string>>;
};
const names: Record<string, Readonly<Record<string, string>>> = {};
const failed: Record<string, string> = {};
const kindOf = (module: Readonly<Record<string, unknown>>, name: string) => {
  try {
    const value = module[name];
    return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  } catch (error) {
    return `unreadable (${String(error)})`;
  }
};
const exit = process.exit.bind(process);
process.exit = () => undefined as never;
if (cli !== undefined) {
  process.execPath = cli.executable;
  process.argv = [cli.executable, cli.executable, "--version"];
  await import(cli.chunk);
}
for (const [key, module] of Object.entries(modules)) {
  try {
    const loaded = (await import(module)) as Readonly<Record<string, unknown>>;
    names[key] = Object.fromEntries(
      Object.keys(loaded).map((name) => [name, kindOf(loaded, name)]),
    );
  } catch (error) {
    failed[key] = String(error);
  }
}
writeFileSync(output, JSON.stringify({ names, failed }));
exit(0);
