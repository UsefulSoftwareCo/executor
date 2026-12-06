import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Predicate, Schema } from "effect";
import type { Json, JsonObject } from "../../../contracts/surface.ts";
import ts from "typescript-5";
import { schemaLines } from "../schema-lines.ts";

const [root, output] = process.argv.slice(2);
if (root === undefined || output === undefined)
  throw new Error("Usage: main-process.ts <repository root> <report file>");

const desktop = join(root, "apps/local/desktop/src");
const parsed = ts.getParsedCommandLineOfConfigFile(
  join(root, "tsconfig.json"),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
);
const program = ts.createProgram([join(desktop, "main.ts")], {
  ...parsed?.options,
  noEmit: true,
  plugins: [],
});
const checker = program.getTypeChecker();

const channelOf = (node: ts.Expression | undefined) => {
  if (node === undefined) return undefined;
  const type = checker.getTypeAtLocation(node);
  return type.isStringLiteral() ? type.value : undefined;
};

const lines: Array<string> = [];
const unresolved: Array<string> = [];
for (const file of program.getSourceFiles()) {
  if (!file.fileName.startsWith(`${desktop}/`)) continue;
  const name = relative(desktop, file.fileName);
  if (name.startsWith("preload-")) continue;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const receiver = node.expression.expression.getText();
      const registers = receiver === "ipcMain" && ["handle", "on", "once"].includes(method);
      const sends = method === "send" && receiver !== "ipcRenderer";
      if (registers || sends) {
        const channel = channelOf(node.arguments[0]);
        if (channel !== undefined && /^executor-[a-z]+:/u.test(channel))
          lines.push(
            registers
              ? `${channel}  main process answers with ipcMain.${method}`
              : `${channel}  main process sends it to renderers with webContents.send`,
          );
        else if (registers)
          unresolved.push(`${name}: ipcMain.${method} on ${node.arguments[0]?.getText() ?? "?"}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
if (unresolved.length > 0)
  throw new Error(
    `IPC handlers on channels that are not known strings:\n  ${unresolved.join("\n  ")}`,
  );
const { AppCall, HostCall } =
  await import("../../../../../apps/local/desktop/src/contracts/installed-apps.ts");
const { desktopChannels } =
  await import("../../../../../apps/local/desktop/src/contracts/bridge-channels.ts");
const isObject = (value: Json | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);
const requestLines = (channel: string, schema: Schema.Top) => {
  const document: Json = JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema)));
  const top = isObject(document) ? document.schema : undefined;
  const members = isObject(top) && Array.isArray(top.anyOf) ? top.anyOf : [];
  const definitions = isObject(document) ? document.definitions : undefined;
  const out: Array<string> = [];
  for (const member of members) {
    const properties = isObject(member) ? member.properties : undefined;
    const method = isObject(properties) ? properties.method : undefined;
    const literal = isObject(method) && Array.isArray(method.enum) ? method.enum[0] : undefined;
    if (!Predicate.isString(literal)) throw new Error(`A ${channel} request has no method literal`);
    out.push(...schemaLines(`${channel}  request ${literal}`, member));
  }
  if (isObject(definitions))
    for (const [name, definition] of Object.entries(definitions))
      out.push(...schemaLines(`${channel}  definition ${name}`, definition));
  return out;
};
lines.push(
  ...requestLines(desktopChannels.hostCall, HostCall),
  ...requestLines(desktopChannels.appCall, AppCall),
);
const channels = [...new Set(lines.map((line) => line.split("  ")[0] ?? ""))];
writeFileSync(output, JSON.stringify({ lines, channels }));
