import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript-5";
import { makeTypeLines } from "./type-lines.ts";

const [root, output] = process.argv.slice(2);
if (root === undefined || output === undefined)
  throw new Error("Usage: stored-records.ts <repository root> <report file>");

const hostEntries = [
  "apps/local/server/src/main.ts",
  "apps/hosted/self-host/src/main.ts",
  "apps/hosted/cloud/src/main.ts",
].map((file) => join(root, file));

const parsed = ts.getParsedCommandLineOfConfigFile(
  join(root, "tsconfig.json"),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
);
const program = ts.createProgram(hostEntries, { ...parsed?.options, noEmit: true, plugins: [] });
const checker = program.getTypeChecker();
const ownFiles = program
  .getSourceFiles()
  .filter(
    (file) =>
      !program.isSourceFileDefaultLibrary(file) &&
      !file.fileName.includes("/node_modules/") &&
      !file.isDeclarationFile,
  );

const fumadbColumn = join(root, "packages/fumadb-effect/src/contracts/schema/column.ts");
const fumadbTable = join(root, "packages/fumadb-effect/src/contracts/schema/table.ts");

const declaredIn = (expression: ts.Expression, file: string, name: string) => {
  const symbol = checker.getSymbolAtLocation(
    ts.isPropertyAccessExpression(expression) ? expression.name : expression,
  );
  if (symbol === undefined) return false;
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return (
    target.name === name &&
    (target.declarations ?? []).some((declaration) => declaration.getSourceFile().fileName === file)
  );
};

const stringArgument = (call: ts.CallExpression) => {
  const [first] = call.arguments;
  return first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
};

type StoredColumn = { readonly table: string; readonly column: string; readonly storage: string };

const isSchema = (type: ts.Type) =>
  type.getProperty("ast") !== undefined &&
  type.getProperty("Type") !== undefined &&
  type.getProperty("Encoded") !== undefined;

const columns = new Map<ts.Symbol, StoredColumn>();
const structuredStorage = (schema: ts.Type) => {
  const encoded = schema.getProperty("Encoded");
  if (encoded === undefined) return undefined;
  const text = checker.typeToString(
    checker.getTypeOfSymbol(encoded),
    undefined,
    ts.TypeFormatFlags.NoTruncation,
  );
  if (/Uint8Array/u.test(text)) return "bytes";
  if (/\bJson\b|\[x: string\]/u.test(text)) return "json";
  return undefined;
};

const columnCallee = (expression: ts.Expression) =>
  ts.isIdentifier(expression) && (expression.text === "column" || expression.text === "idColumn");

for (const file of ownFiles.filter((source) => source.text.includes("fumadb-effect")))
  ts.forEachChild(file, function visit(node): void {
    if (
      ts.isCallExpression(node) &&
      columnCallee(node.expression) &&
      (declaredIn(node.expression, fumadbColumn, "column") ||
        declaredIn(node.expression, fumadbColumn, "idColumn"))
    ) {
      let chained: ts.Node = node;
      while (
        chained.parent !== undefined &&
        ts.isPropertyAccessExpression(chained.parent) &&
        chained.parent.parent !== undefined &&
        ts.isCallExpression(chained.parent.parent) &&
        chained.parent.parent.expression === chained.parent
      )
        chained = chained.parent.parent;
      const assignment = chained.parent;
      const literal = assignment?.parent;
      const tableCall = literal?.parent;
      const schemaArgument = node.arguments[1];
      if (
        ts.isPropertyAssignment(assignment) &&
        ts.isObjectLiteralExpression(literal) &&
        tableCall !== undefined &&
        ts.isCallExpression(tableCall) &&
        declaredIn(tableCall.expression, fumadbTable, "table") &&
        schemaArgument !== undefined
      ) {
        const storage = structuredStorage(checker.getTypeAtLocation(schemaArgument));
        const table = stringArgument(tableCall);
        const column = stringArgument(node);
        const symbol = checker.getSymbolAtLocation(assignment.name);
        if (
          storage !== undefined &&
          table !== undefined &&
          column !== undefined &&
          symbol !== undefined
        )
          columns.set(symbol, { table, column, storage });
      }
    }
    ts.forEachChild(node, visit);
  });

const columnNames = new Set([...columns.keys()].map((symbol) => symbol.name));
const packageOf = (file: string) => {
  for (let directory = dirname(file); directory.startsWith(root); directory = dirname(directory))
    if (existsSync(join(directory, "package.json"))) return directory;
  return root;
};
const tablePackages = new Set(
  [...columns.keys()].flatMap((symbol) =>
    (symbol.declarations ?? []).map((declaration) =>
      packageOf(declaration.getSourceFile().fileName),
    ),
  ),
);
const readerFiles = ownFiles.filter((file) => tablePackages.has(packageOf(file.fileName)));
const aliases = new Map<ts.Symbol, StoredColumn>(columns);

const columnOf = (symbol: ts.Symbol | undefined) => {
  if (symbol === undefined) return undefined;
  for (const rootSymbol of checker.getRootSymbols(symbol)) {
    const found = aliases.get(rootSymbol);
    if (found !== undefined) return found;
  }
  return aliases.get(symbol);
};

const trivial = (type: ts.Type) => {
  const encoded = type.getProperty("Type");
  if (encoded === undefined) return false;
  const text = checker.typeToString(checker.getTypeOfSymbol(encoded));
  return /^(?:unknown|Json|Uint8Array|\{ readonly \[x: string\]: Json; \}|JsonObject)$/u.test(text);
};

const schemaArguments = (call: ts.CallExpression, except?: ts.Node) =>
  call.arguments.filter(
    (argument) => argument !== except && isSchema(checker.getTypeAtLocation(argument)),
  );

const enclosingFunction = (node: ts.Node): ts.Node | undefined => {
  for (let current = node.parent; current !== undefined; current = current.parent)
    if (ts.isFunctionLike(current)) return current;
  return undefined;
};

const usagesInScope = (identifier: ts.Identifier) => {
  const symbol = checker.getSymbolAtLocation(identifier);
  const scope = enclosingFunction(identifier) ?? identifier.getSourceFile();
  const found: Array<ts.Identifier> = [];
  if (symbol === undefined) return found;
  ts.forEachChild(scope, function visit(node): void {
    if (
      ts.isIdentifier(node) &&
      node !== identifier &&
      checker.getSymbolAtLocation(node) === symbol
    )
      found.push(node);
    ts.forEachChild(node, visit);
  });
  return found;
};

const initializerOf = (expression: ts.Expression) => {
  if (!ts.isIdentifier(expression)) return undefined;
  const declaration = checker.getSymbolAtLocation(expression)?.valueDeclaration;
  return declaration !== undefined && ts.isVariableDeclaration(declaration)
    ? declaration.initializer
    : undefined;
};

const boundSchemas = (callee: ts.Expression): Array<ts.Expression> => {
  if (ts.isCallExpression(callee)) return schemaArguments(callee);
  const initializer = initializerOf(callee);
  return initializer !== undefined && ts.isCallExpression(initializer)
    ? schemaArguments(initializer)
    : [];
};

const localParameter = (callee: ts.Expression, index: number) => {
  const initializer = initializerOf(callee);
  if (
    initializer === undefined ||
    !(ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) ||
    initializer.getSourceFile().isDeclarationFile
  )
    return undefined;
  const parameter = initializer.parameters[index];
  return parameter !== undefined && ts.isIdentifier(parameter.name) ? parameter.name : undefined;
};

const decodeSchemas = (start: ts.Expression, depth: number): Array<ts.Expression> => {
  if (depth > 6) return [];
  const out: Array<ts.Expression> = [];
  let node: ts.Node = start;
  while (
    node.parent !== undefined &&
    (ts.isParenthesizedExpression(node.parent) ||
      ts.isAwaitExpression(node.parent) ||
      ts.isYieldExpression(node.parent) ||
      ts.isNonNullExpression(node.parent) ||
      ts.isAsExpression(node.parent) ||
      (ts.isCallExpression(node.parent) &&
        node.parent.arguments.length === 1 &&
        ts.isPropertyAccessExpression(node.parent.expression) &&
        ts.isIdentifier(node.parent.expression.expression) &&
        node.parent.expression.expression.text === "Redacted"))
  )
    node = node.parent;
  const parent = node.parent;
  if (parent === undefined) return out;
  const fromResult = (result: ts.Expression) => {
    const holder = result.parent;
    if (holder !== undefined && ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name))
      for (const usage of usagesInScope(holder.name)) out.push(...decodeSchemas(usage, depth + 1));
    if (
      holder !== undefined &&
      ts.isPropertyAccessExpression(holder) &&
      holder.name.text === "pipe"
    ) {
      const pipe = holder.parent;
      if (pipe !== undefined && ts.isCallExpression(pipe)) {
        ts.forEachChild(pipe, function visit(child): void {
          if (ts.isCallExpression(child)) out.push(...schemaArguments(child));
          ts.forEachChild(child, visit);
        });
        out.push(...decodeSchemas(pipe, depth + 1));
      }
    }
  };
  if (ts.isCallExpression(parent) && parent.arguments.some((argument) => argument === node)) {
    const found = [...schemaArguments(parent, node), ...boundSchemas(parent.expression)];
    const useful = found.filter((schema) => !trivial(checker.getTypeAtLocation(schema)));
    out.push(...useful);
    if (useful.length > 0) return out;
    const index = parent.arguments.findIndex((argument) => argument === node);
    const parameter = localParameter(parent.expression, index);
    if (parameter !== undefined)
      for (const usage of usagesInScope(parameter)) out.push(...decodeSchemas(usage, depth + 1));
    fromResult(parent);
    return out;
  }
  if (ts.isExpression(node)) fromResult(node);
  return out;
};

type Read = {
  readonly column: StoredColumn;
  readonly schemas: ReadonlyArray<ts.Expression>;
  readonly row?: true;
};
const reads: Array<Read> = [];

const rowSchemaFields = (schema: ts.Expression, column: StoredColumn) => {
  const type = checker.getTypeAtLocation(schema);
  const typeSymbol = type.getProperty("Type");
  if (typeSymbol === undefined) return;
  const property = checker
    .getTypeOfSymbol(typeSymbol)
    .getProperty([...columns].find(([, value]) => value === column)?.[0].name ?? "");
  if (property === undefined) return;
  for (const rootSymbol of checker.getRootSymbols(property)) aliases.set(rootSymbol, column);
  aliases.set(property, column);
};

const scan = () => {
  const before = aliases.size;
  reads.length = 0;
  for (const file of readerFiles)
    ts.forEachChild(file, function visit(node): void {
      if (ts.isPropertyAccessExpression(node) && columnNames.has(node.name.text)) {
        const column = columnOf(checker.getSymbolAtLocation(node.name));
        if (column !== undefined) reads.push({ column, schemas: decodeSchemas(node, 0) });
      }
      if (
        ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.parent) &&
        columnNames.has((node.propertyName ?? node.name).getText())
      ) {
        const type = checker.getTypeAtLocation(node.parent);
        const column = columnOf(type.getProperty((node.propertyName ?? node.name).getText()));
        if (column !== undefined && ts.isIdentifier(node.name)) {
          const schemas = usagesInScope(node.name).flatMap((usage) => decodeSchemas(usage, 0));
          reads.push({ column, schemas });
        }
      }
      if (ts.isCallExpression(node)) {
        const decoded = node.arguments.find((argument) => {
          const type = checker.getTypeAtLocation(argument);
          return type
            .getProperties()
            .some((property) => columnNames.has(property.name) && columnOf(property) !== undefined);
        });
        if (decoded !== undefined) {
          const schemas = [...schemaArguments(node, decoded), ...boundSchemas(node.expression)];
          const type = checker.getTypeAtLocation(decoded);
          for (const property of type.getProperties()) {
            const column = columnOf(property);
            if (column === undefined) continue;
            for (const schema of schemas) rowSchemaFields(schema, column);
            const useful = schemas.filter((schema) => !trivial(checker.getTypeAtLocation(schema)));
            if (useful.length > 0 && column.storage === "json")
              reads.push({ column, schemas: useful, row: true });
          }
        }
      }
      ts.forEachChild(node, visit);
    });
  return aliases.size !== before;
};

for (let pass = 0; pass < 4 && scan(); pass += 1);

const keyOf = (column: StoredColumn) => `${column.table}.${column.column}`;
const symbolOf = (expression: ts.Expression) => {
  const node = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  const symbol = checker.getSymbolAtLocation(node);
  if (symbol === undefined) return undefined;
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
};

const lines = makeTypeLines(program, root);
const rootSymbols = new Map<ts.Symbol, string>();
const byColumn = new Map<string, Set<string>>();
const inlineTypes = new Map<string, ts.Type>();
const rowSchemas = new Set<string>();
for (const column of columns.values()) byColumn.set(keyOf(column), new Set());
for (const read of reads)
  for (const schema of read.schemas) {
    const symbol = symbolOf(schema);
    const declaration = symbol?.valueDeclaration;
    const named =
      symbol !== undefined &&
      declaration !== undefined &&
      (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration));
    if (!named) {
      const name = `${keyOf(read.column)} inline schema`;
      inlineTypes.set(name, checker.getTypeAtLocation(schema));
      byColumn.get(keyOf(read.column))?.add(name);
      continue;
    }
    rootSymbols.set(symbol, symbol.name);
    byColumn.get(keyOf(read.column))?.add(symbol.name);
    if (read.row === true) rowSchemas.add(`${keyOf(read.column)}|${symbol.name}`);
  }

const counts = new Map<string, number>();
for (const name of rootSymbols.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
const display = (symbol: ts.Symbol) => {
  const name = rootSymbols.get(symbol) ?? symbol.name;
  return (counts.get(name) ?? 0) > 1
    ? `${name}@${relative(root, symbol.valueDeclaration?.getSourceFile().fileName ?? "")}`
    : name;
};
const columnLines = [...byColumn].flatMap(([key, names]) => {
  const column = [...columns.values()].find((value) => keyOf(value) === key);
  const decoders = [
    ...[...rootSymbols.keys()].filter((symbol) => names.has(symbol.name)).map(display),
    ...[...names].filter((name) => inlineTypes.has(name)),
  ];
  return decoders.length === 0
    ? [`${key}  ${column?.storage}: no decoding schema found on its read path`]
    : decoders.map(
        (name) =>
          `${key}  ${column?.storage}: decoded as ${name}${rowSchemas.has(`${key}|${name}`) ? " (the whole row)" : ""}`,
      );
});

const symbols = [...rootSymbols.keys()].map((symbol) => ({
  name: display(symbol),
  target: lines.register(display(symbol), symbol),
}));
const shapes = lines.render(
  [
    {
      prefix: "record",
      symbols: [...symbols, ...[...inlineTypes].map(([name, type]) => ({ name, type }))],
    },
  ],
  "record",
  "",
);

writeFileSync(
  output,
  JSON.stringify({
    columns: columnLines.map((line) => line.replaceAll(`${root}/`, "")),
    shapes: shapes.map((line) => line.replaceAll(`${root}/`, "")),
  }),
);
