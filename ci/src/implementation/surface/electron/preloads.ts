import { writeFileSync } from "node:fs";
import { register } from "node:module";
import { Predicate } from "effect";
import { desktopChannels } from "../../../../../apps/local/desktop/src/contracts/bridge-channels.ts";
import { probeServer, takeRecords, type IpcRecord } from "./ipc-record.ts";

register("./loader.ts", import.meta.url);

const output = process.argv[2];
if (output === undefined) throw new Error("Usage: preloads.ts <report file>");

const preloads = ["preload-host.ts", "preload-app.ts", "preload-menu.ts"] as const;
const placeholder: unknown = Object.freeze(Object.create(null));

const shape = (value: unknown): string => {
  if (value === placeholder) return "<argument>";
  if (value === probeServer) return "<server URL>";
  if (Array.isArray(value)) return `[${value.map(shape).join(", ")}]`;
  if (Predicate.isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${key}: ${key === "method" ? JSON.stringify(Reflect.get(value, key)) : shape(Reflect.get(value, key))}`,
      )
      .join(", ")}}`;
  return JSON.stringify(value) ?? String(value);
};

const ipcText = (record: IpcRecord) =>
  `${record.kind} ${record.channel}${record.args.length === 0 ? "" : ` ${record.args.map(shape).join(", ")}`}`;

const callEffects = (fn: Parameters<typeof Reflect.apply>[0]) => {
  takeRecords();
  const returned: unknown = Reflect.apply(
    fn,
    undefined,
    Array.from({ length: fn.length }, () => placeholder),
  );
  const effects = takeRecords().map(ipcText);
  if (Predicate.isFunction(returned)) effects.push("returns an unsubscribe function");
  return effects.length === 0 ? ["no IPC"] : effects;
};

const lines: Array<string> = [];
const touched = new Set<string>();
for (const preload of preloads) {
  let scripts = 0;
  await import(`../../../../../apps/local/desktop/src/${preload}`);
  const records = takeRecords();
  for (const record of records) {
    if (record.kind !== "expose" && record.kind !== "execute") touched.add(record.channel);
    if (record.kind === "expose") {
      const api = record.args[0];
      const key = `${preload}  window.${record.channel}`;
      lines.push(`${key}  exposed${Object.isFrozen(api) ? ", frozen" : ""}`);
      if (!Predicate.isObject(api)) continue;
      for (const member of Object.keys(api).sort()) {
        const value: unknown = Reflect.get(api, member);
        if (Predicate.isFunction(value)) {
          lines.push(`${key}.${member}  function of ${value.length} arguments`);
          for (const effect of callEffects(value)) {
            lines.push(`${key}.${member}  ${effect}`);
            const channel = effect.split(" ")[1];
            if (channel !== undefined) touched.add(channel);
          }
        } else lines.push(`${key}.${member}  value ${shape(value)}`);
      }
    } else if (record.kind === "execute") {
      scripts += 1;
      const key = `${preload}  executeInMainWorld script ${scripts}`;
      lines.push(`${key}`);
      record.args.forEach((argument, position) => {
        if (Predicate.isFunction(argument))
          for (const effect of callEffects(argument))
            lines.push(`${key} argument ${position + 1}  ${effect}`);
        else lines.push(`${key} argument ${position + 1}  value ${shape(argument)}`);
      });
    } else lines.push(`${preload}  at load: ${ipcText(record)}`);
  }
}

const untouched = Object.values(desktopChannels).filter((channel) => !touched.has(channel));
if (untouched.length > 0)
  throw new Error(`Declared desktop channels no preload uses: ${untouched.join(", ")}`);

writeFileSync(
  output,
  JSON.stringify([
    ...lines,
    ...Object.entries(desktopChannels).map(
      ([name, channel]) => `channel ${channel}  declared as desktopChannels.${name}`,
    ),
  ]),
);
