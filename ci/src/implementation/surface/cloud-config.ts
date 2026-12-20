import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript-5";

const [root, output] = process.argv.slice(2);
if (root === undefined || output === undefined)
  throw new Error("Usage: cloud-config.ts <repository root> <report file>");

const namedFirst = new Set([
  "String",
  "NonEmptyString",
  "Number",
  "Int",
  "Finite",
  "Boolean",
  "Redacted",
  "Duration",
  "Url",
  "Port",
  "LogLevel",
  "Date",
]);

const parsed = ts.getParsedCommandLineOfConfigFile(
  join(root, "tsconfig.json"),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
);
const program = ts.createProgram([join(root, "apps/hosted/cloud/src/main.ts")], {
  ...parsed?.options,
  noEmit: true,
  plugins: [],
});
const checker = program.getTypeChecker();

const names = (node: ts.Expression | undefined) => {
  if (node === undefined) return undefined;
  const type = checker.getTypeAtLocation(node);
  const members = type.isUnion() ? type.types : [type];
  const values = members.map((member) => (member.isStringLiteral() ? member.value : undefined));
  return values.every((value): value is string => value !== undefined) ? values : undefined;
};

const lines = new Set<string>();
for (const file of program.getSourceFiles()) {
  const path = relative(root, file.fileName);
  if (path.startsWith("..") || path.includes("node_modules/") || file.isDeclarationFile) continue;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "Config"
    ) {
      const constructor = node.expression.name.text;
      const argument =
        constructor === "schema"
          ? node.arguments[1]
          : namedFirst.has(constructor)
            ? node.arguments[0]
            : undefined;
      if (argument !== undefined) {
        const keys = names(argument);
        if (keys === undefined)
          lines.add(`(a name its caller passes)  Config.${constructor} in ${path}`);
        else for (const key of keys) lines.add(`${key}  Config.${constructor} in ${path}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
writeFileSync(output, JSON.stringify([...lines]));
