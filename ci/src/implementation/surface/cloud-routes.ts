import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript-5";

const [root, output] = process.argv.slice(2);
if (root === undefined || output === undefined)
  throw new Error("Usage: cloud-routes.ts <repository root> <report file>");

export type SourceRoute = {
  readonly method: string;
  readonly path: string;
  readonly endpoint: string | undefined;
};

export type CloudRouteReport = {
  readonly hosts: Readonly<Record<string, ReadonlyArray<SourceRoute>>>;
  readonly apis: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly unresolved: ReadonlyArray<string>;
};

const hostVariables = { main: "routes", mcp: "mcpHost", api: "apiHost", edge: "edgeHost" };
const reflectedApis = new Set(["ExecutorCloudApi"]);
const endpointMethods: Readonly<Record<string, string>> = {
  get: "GET",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  del: "DELETE",
  delete: "DELETE",
  head: "HEAD",
  options: "OPTIONS",
};

const mainFile = join(root, "apps/hosted/cloud/src/main.ts");
const parsed = ts.getParsedCommandLineOfConfigFile(
  join(root, "tsconfig.json"),
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined },
);
const program = ts.createProgram([mainFile], { ...parsed?.options, noEmit: true, plugins: [] });
const checker = program.getTypeChecker();
const main = program.getSourceFile(mainFile);
if (main === undefined) throw new Error("The Cloud main module did not load");

type Binding =
  | { readonly kind: "expression"; readonly node: ts.Expression; readonly env: Env }
  | { readonly kind: "strings"; readonly values: ReadonlyArray<string> };
type Env = ReadonlyMap<ts.Symbol, Binding>;
const emptyEnv: Env = new Map();

const unresolved = new Set<string>();
const where = (node: ts.Node) => {
  const file = node.getSourceFile();
  const { line } = file.getLineAndCharacterOfPosition(node.getStart());
  return `${relative(root, file.fileName)}:${line + 1}`;
};
const giveUp = (node: ts.Node, why: string) => {
  unresolved.add(`${why}: ${node.getText().replace(/\s+/gu, " ").slice(0, 160)} (${where(node)})`);
};

const bare = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node)
    ? bare(node.expression)
    : node;

const symbolOf = (node: ts.Node) => {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;
};

const initializerOf = (node: ts.Node): ts.Expression | undefined => {
  const declaration = symbolOf(node)?.valueDeclaration;
  if (declaration === undefined) return undefined;
  if (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration))
    return declaration.initializer;
  if (ts.isShorthandPropertyAssignment(declaration))
    return initializerOf(declaration.name) ?? undefined;
  return undefined;
};

const literalsOfType = (type: ts.Type): ReadonlyArray<string> | undefined => {
  const members = type.isUnion() ? type.types : [type];
  const values = members.map((member) => (member.isStringLiteral() ? member.value : undefined));
  return values.every((value): value is string => value !== undefined) ? values : undefined;
};

const cross = (parts: ReadonlyArray<ReadonlyArray<string>>) =>
  parts.reduce<ReadonlyArray<string>>(
    (done, next) => done.flatMap((left) => next.map((right) => `${left}${right}`)),
    [""],
  );

const strings = (input: ts.Expression, env: Env): ReadonlyArray<string> | undefined => {
  const node = bare(input);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    const parts: Array<ReadonlyArray<string>> = [[node.head.text]];
    for (const span of node.templateSpans) {
      const values = strings(span.expression, env);
      if (values === undefined) return undefined;
      parts.push(values, [span.literal.text]);
    }
    return cross(parts);
  }
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const symbol = symbolOf(ts.isIdentifier(node) ? node : node.name);
    const bound = symbol === undefined ? undefined : env.get(symbol);
    if (bound?.kind === "strings") return bound.values;
    if (bound?.kind === "expression") return strings(bound.node, bound.env);
    const initializer = initializerOf(ts.isIdentifier(node) ? node : node.name);
    const resolved = initializer === undefined ? undefined : strings(initializer, emptyEnv);
    return resolved ?? literalsOfType(checker.getTypeAtLocation(node));
  }
  return literalsOfType(checker.getTypeAtLocation(node));
};

const runtimeLists = new Map<string, ReadonlyArray<string>>();
const wantedLists = new Map<string, { readonly file: string; readonly name: string }>();

const exportedList = (node: ts.Identifier | ts.PropertyAccessExpression) => {
  const declaration = symbolOf(ts.isIdentifier(node) ? node : node.name)?.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    !ts.isIdentifier(declaration.name) ||
    !ts.isSourceFile(declaration.parent.parent.parent)
  )
    return undefined;
  const file = declaration.getSourceFile().fileName;
  const key = `${file}#${declaration.name.text}`;
  const known = runtimeLists.get(key);
  if (known === undefined) wantedLists.set(key, { file, name: declaration.name.text });
  return known;
};

const arrayStrings = (input: ts.Expression, env: Env): ReadonlyArray<string> | undefined => {
  const node = bare(input);
  if (ts.isArrayLiteralExpression(node)) {
    const values: Array<string> = [];
    for (const element of node.elements) {
      const found = ts.isSpreadElement(element)
        ? arrayStrings(element.expression, env)
        : strings(element, env);
      if (found === undefined) return undefined;
      values.push(...found);
    }
    return values;
  }
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const initializer = initializerOf(ts.isIdentifier(node) ? node : node.name);
    if (initializer !== undefined) {
      const found = arrayStrings(initializer, emptyEnv);
      if (found !== undefined) return found;
    }
    const exported = exportedList(node);
    if (exported !== undefined) return exported;
  }
  const type = checker.getTypeAtLocation(node);
  const element = checker.isArrayType(type)
    ? checker.getTypeArguments(type as ts.TypeReference)[0]
    : checker.isTupleType(type)
      ? undefined
      : undefined;
  if (checker.isTupleType(type)) {
    const members = checker.getTypeArguments(type as ts.TypeReference).map(literalsOfType);
    return members.every((member): member is ReadonlyArray<string> => member !== undefined)
      ? members.flat()
      : undefined;
  }
  return element === undefined ? undefined : literalsOfType(element);
};

const returnedExpressions = (fn: ts.SignatureDeclaration): ReadonlyArray<ts.Expression> => {
  if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) return [fn.body];
  const body = "body" in fn ? fn.body : undefined;
  if (body === undefined || !ts.isBlock(body)) return [];
  const found: Array<ts.Expression> = [];
  const visit = (node: ts.Node) => {
    if (ts.isReturnStatement(node) && node.expression !== undefined) found.push(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found;
};

const functionOf = (callee: ts.Expression): ts.SignatureDeclaration | undefined => {
  const node = bare(callee);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  const target = ts.isPropertyAccessExpression(node) ? node.name : node;
  const declaration = symbolOf(target)?.valueDeclaration;
  if (declaration === undefined) return undefined;
  if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration))
    return declaration;
  const initializer =
    ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)
      ? declaration.initializer
      : undefined;
  const value = initializer === undefined ? undefined : bare(initializer);
  return value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
    ? value
    : undefined;
};

const bind = (
  fn: ts.SignatureDeclaration,
  args: ReadonlyArray<ts.Expression>,
  env: Env,
  outer: Env,
): Env => {
  const next = new Map(outer);
  fn.parameters.forEach((parameter, index) => {
    const argument = args[index];
    const symbol = symbolOf(parameter.name);
    if (argument !== undefined && symbol !== undefined)
      next.set(symbol, { kind: "expression", node: argument, env });
  });
  return next;
};

const calleeText = (node: ts.CallExpression) => {
  const callee = bare(node.expression);
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
    ? `${callee.expression.text}.${callee.name.text}`
    : undefined;
};

type Found = { routes: Array<SourceRoute>; apis: Set<string> };

const apiRoutes = (
  input: ts.Expression,
  env: Env,
  visiting: Set<ts.Node>,
): { routes: Array<SourceRoute>; group: string | undefined } | undefined => {
  const node = bare(input);
  if (visiting.has(node)) return undefined;
  visiting.add(node);
  try {
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const symbol = symbolOf(ts.isIdentifier(node) ? node : node.name);
      const bound = symbol === undefined ? undefined : env.get(symbol);
      if (bound?.kind === "expression") return apiRoutes(bound.node, bound.env, visiting);
      const initializer = initializerOf(ts.isIdentifier(node) ? node : node.name);
      return initializer === undefined ? undefined : apiRoutes(initializer, emptyEnv, visiting);
    }
    if (!ts.isCallExpression(node)) return undefined;
    const text = calleeText(node);
    const [first, second] = node.arguments;
    if (text === "HttpApi.make") return { routes: [], group: undefined };
    if (text === "HttpApiGroup.make") {
      const name = first === undefined ? undefined : strings(first, env)?.[0];
      return name === undefined ? undefined : { routes: [], group: name };
    }
    if (text?.startsWith("HttpApiEndpoint.") === true) {
      const method = endpointMethods[text.slice("HttpApiEndpoint.".length)];
      const name = first === undefined ? undefined : strings(first, env)?.[0];
      const path = second === undefined ? undefined : strings(second, env)?.[0];
      return method === undefined || name === undefined || path === undefined
        ? undefined
        : { routes: [{ method, path, endpoint: name }], group: undefined };
    }
    const callee = bare(node.expression);
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const receiver = apiRoutes(callee.expression, env, visiting);
    if (receiver === undefined) return undefined;
    if (callee.name.text === "add") {
      const routes = [...receiver.routes];
      for (const argument of node.arguments) {
        const part = apiRoutes(argument, env, visiting);
        if (part === undefined) return undefined;
        routes.push(
          ...part.routes.map((route) => ({
            ...route,
            endpoint:
              receiver.group !== undefined && route.endpoint !== undefined
                ? `${receiver.group}.${route.endpoint}`
                : route.endpoint,
          })),
        );
      }
      return { routes, group: receiver.group };
    }
    if (callee.name.text === "prefix") {
      const prefix = first === undefined ? undefined : strings(first, env)?.[0];
      return prefix === undefined
        ? undefined
        : {
            routes: receiver.routes.map((route) => ({ ...route, path: `${prefix}${route.path}` })),
            group: receiver.group,
          };
    }
    return receiver;
  } finally {
    visiting.delete(node);
  }
};

const layer = (input: ts.Expression, env: Env, found: Found, visiting: Set<ts.Node>): void => {
  const node = bare(input);
  if (visiting.has(node)) return;
  visiting.add(node);
  try {
    if (ts.isYieldExpression(node) && node.expression !== undefined)
      return layer(node.expression, env, found, visiting);
    if (ts.isConditionalExpression(node)) {
      layer(node.whenTrue, env, found, visiting);
      return layer(node.whenFalse, env, found, visiting);
    }
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      const bound = symbol === undefined ? undefined : env.get(symbol);
      if (bound?.kind === "expression") return layer(bound.node, bound.env, found, visiting);
      const initializer = initializerOf(node);
      if (initializer === undefined) return giveUp(node, "a route layer with no readable value");
      return layer(initializer, emptyEnv, found, visiting);
    }
    if (!ts.isCallExpression(node)) return giveUp(node, "not a route layer expression");
    const text = calleeText(node);
    if (text === "HttpRouter.add" || text === "HttpRouter.route") {
      const [method, path] = node.arguments;
      const methods = method === undefined ? undefined : strings(method, env);
      const paths = path === undefined ? undefined : strings(path, env);
      if (methods === undefined || paths === undefined)
        return giveUp(node, "a route whose method or path is not a known string");
      for (const m of methods)
        for (const p of paths) found.routes.push({ method: m, path: p, endpoint: undefined });
      return;
    }
    if (text === "HttpRouter.addAll") {
      const [list] = node.arguments;
      const array = list === undefined ? undefined : bare(list);
      if (array !== undefined && ts.isArrayLiteralExpression(array)) {
        for (const element of array.elements) elementLayer(element, env, found, visiting);
        return;
      }
      if (array !== undefined && mappedLayers(array, env, found, visiting)) return;
      return giveUp(node, "addAll over a list this reader cannot follow");
    }
    if (text === "Layer.mergeAll" || text === "Layer.merge" || text === "Layer.unwrap") {
      for (const argument of node.arguments) elementLayer(argument, env, found, visiting);
      return;
    }
    if (text === "Effect.gen") {
      const fn = node.arguments.find((argument): argument is ts.FunctionExpression =>
        ts.isFunctionExpression(argument),
      );
      if (fn === undefined) return giveUp(node, "Effect.gen without a generator");
      for (const returned of returnedExpressions(fn)) layer(returned, env, found, visiting);
      return;
    }
    if (text === "HttpApiBuilder.layer") {
      const [api] = node.arguments;
      const routes = api === undefined ? undefined : apiRoutes(api, env, new Set());
      if (routes === undefined) return giveUp(node, "an HttpApi this reader cannot follow");
      found.routes.push(...routes.routes);
      return;
    }
    const callee = bare(node.expression);
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === "pipe")
      return layer(callee.expression, env, found, visiting);
    const fn = functionOf(callee);
    if (fn === undefined) return giveUp(node, "a call to a function this reader cannot find");
    const inner = bind(fn, node.arguments, env, env);
    const returned = returnedExpressions(fn);
    if (returned.length === 0) return giveUp(node, "a function that returns no route layer");
    for (const expression of returned) layer(expression, inner, found, visiting);
  } finally {
    visiting.delete(node);
  }
};

const mappedLayers = (
  node: ts.Expression,
  env: Env,
  found: Found,
  visiting: Set<ts.Node>,
): boolean => {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== "map"
  )
    return false;
  const values = arrayStrings(node.expression.expression, env);
  const fn = node.arguments[0] === undefined ? undefined : functionOf(node.arguments[0]);
  const parameter = fn?.parameters[0];
  const symbol = parameter === undefined ? undefined : symbolOf(parameter.name);
  if (values === undefined || fn === undefined || symbol === undefined) {
    giveUp(node, "a mapped list of routes this reader cannot follow");
    return true;
  }
  for (const value of values) {
    const inner = new Map(env);
    inner.set(symbol, { kind: "strings", values: [value] });
    for (const returned of returnedExpressions(fn)) layer(returned, inner, found, visiting);
  }
  return true;
};

const elementLayer = (
  element: ts.Expression,
  env: Env,
  found: Found,
  visiting: Set<ts.Node>,
): void => {
  if (!ts.isSpreadElement(element)) return layer(element, env, found, visiting);
  const spread = bare(element.expression);
  for (const name of reflectedApis)
    if (spread.getText().includes(`${name}.groups`)) {
      found.apis.add(name);
      return;
    }
  if (mappedLayers(spread, env, found, visiting)) return;
  giveUp(spread, "a spread of routes this reader cannot follow");
};

const declarations = new Map<string, ts.VariableDeclaration>();
const collect = (node: ts.Node) => {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
    declarations.set(node.name.text, node);
  ts.forEachChild(node, collect);
};
collect(main);

const readHosts = () => {
  unresolved.clear();
  const hosts: Record<string, ReadonlyArray<SourceRoute>> = {};
  const apis: Record<string, ReadonlyArray<string>> = {};
  for (const [host, variable] of Object.entries(hostVariables)) {
    const initializer = declarations.get(variable)?.initializer;
    if (initializer === undefined)
      throw new Error(`The Cloud main module no longer declares ${variable}`);
    const found: Found = { routes: [], apis: new Set() };
    layer(initializer, emptyEnv, found, new Set());
    hosts[host] = found.routes;
    apis[host] = [...found.apis].sort();
  }
  return { hosts, apis };
};

readHosts();
for (const [key, { file, name }] of wantedLists) {
  const module: Record<string, unknown> = await import(file);
  const value = module[name];
  if (Array.isArray(value) && value.every((entry) => typeof entry === "string"))
    runtimeLists.set(key, value);
}
const { hosts, apis } = readHosts();
const report: CloudRouteReport = { hosts, apis, unresolved: [...unresolved].sort() };
writeFileSync(output, JSON.stringify(report));
