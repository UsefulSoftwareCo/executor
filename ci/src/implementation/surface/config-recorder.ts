import { ConfigProvider, Effect } from "effect";
import type { ConfigRead } from "../../contracts/surface.ts";

const framePath = /(?:file:\/\/)?(\/[^\s():]+?):\d+:\d+/u;
const buildOutput = /(?:^|\/)dist\//u;

const readerOf = (root: string, stack: string | undefined) => {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    if (/[ (]node:/u.test(line)) return "dependency node";
    const file = framePath.exec(line)?.[1];
    if (file === undefined) continue;
    const dependency = file.lastIndexOf("/node_modules/");
    if (dependency !== -1) {
      const rest = file.slice(dependency + "/node_modules/".length).split("/");
      const name = rest[0]?.startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
      if (name === "effect" || name === ".bun") continue;
      return `dependency ${name}`;
    }
    if (!file.startsWith(`${root}/`)) continue;
    const relative = file.slice(root.length + 1);
    if (relative.startsWith("ci/")) continue;
    return buildOutput.test(relative) ? undefined : relative;
  }
  return "unknown";
};

export const recordConfigReads = (root: string, values: Readonly<Record<string, string>>) => {
  const reads = new Map<string, { via: ConfigRead["via"]; readers: Set<string> }>();
  const note = (key: string, via: ConfigRead["via"], reader: string) => {
    const id = `${via} ${key}`;
    const entry = reads.get(id) ?? { via, readers: new Set<string>() };
    entry.readers.add(reader);
    reads.set(id, entry);
  };
  const base = ConfigProvider.fromUnknown(values);
  const provider = ConfigProvider.make((path) =>
    Effect.suspend(() => {
      const key = path.map(String).join("_");
      if (key !== "") note(key, "effect-config", "Config");
      return base.load(path);
    }),
  );
  const environment: Record<string, string | undefined> = { ...values };
  const noteSourceRead = (key: string | symbol) => {
    if (typeof key !== "string") return;
    const reader = readerOf(root, new Error().stack);
    if (reader !== undefined) note(key, "process-env", reader);
  };
  let copying: string | symbol | undefined;
  process.env = new Proxy(environment, {
    getOwnPropertyDescriptor: (target, key) => {
      copying = key;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get: (target, key) => {
      if (copying === key) copying = undefined;
      else noteSourceRead(key);
      return Reflect.get(target, key);
    },
    has: (target, key) => {
      copying = undefined;
      noteSourceRead(key);
      return Reflect.has(target, key);
    },
  });
  return {
    provider,
    reads: (): ReadonlyArray<ConfigRead> =>
      [...reads].map(([id, entry]) => ({
        key: id.slice(entry.via.length + 1),
        via: entry.via,
        readers: [...entry.readers].sort(),
      })),
  };
};
