import { existsSync } from "node:fs";
import { definePlugin, defineRule, type ESTree } from "@oxlint/plugins";

const hoistedToModule = (node: ESTree.Node) => {
  for (let current = node.parent; current !== null; current = current.parent) {
    switch (current.type) {
      case "Program":
        return true;
      case "ArrowFunctionExpression":
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "StaticBlock":
      case "TSModuleBlock":
        return false;
    }
  }
  return false;
};

const declaredInModuleBody = (node: ESTree.VariableDeclaration) =>
  node.parent.type === "Program" ||
  (node.parent.type === "ExportNamedDeclaration" && node.parent.parent.type === "Program");

const noModuleLevelMutableState = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep mutable state out of module-level let and var bindings." },
    messages: {
      moduleState:
        "Module-level let and var are shared by every request a Worker isolate or server process handles. Keep state in a Ref or service owned by a Layer, or in storage.",
    },
  },
  create: (context) => ({
    VariableDeclaration(node) {
      if (node.declare || (node.kind !== "let" && node.kind !== "var")) return;
      if (node.kind === "let" ? declaredInModuleBody(node) : hoistedToModule(node))
        context.report({ node, messageId: "moduleState" });
    },
  }),
});

const runners = new Set([
  "runCallback",
  "runCallbackWith",
  "runFork",
  "runForkWith",
  "runPromise",
  "runPromiseExit",
  "runPromiseExitWith",
  "runPromiseWith",
  "runSync",
  "runSyncExit",
  "runSyncExitWith",
  "runSyncWith",
]);

const manualRunner = (callee: ESTree.Node) => {
  if (
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.object.type !== "Identifier" ||
    callee.property.type !== "Identifier"
  )
    return undefined;
  const call = `${callee.object.name}.${callee.property.name}`;
  if (callee.object.name === "Effect" && runners.has(callee.property.name)) return call;
  if (call === "ManagedRuntime.make") return call;
  return undefined;
};

const noManualEffectRuntimeInTests = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Run scenario Effects through @effect/vitest instead of starting a runtime by hand.",
    },
    messages: {
      manualRunner:
        "{{call}} runs an Effect outside the scenario's runtime. Use @effect/vitest `layer` and `it.effect`, and inject capabilities as services. Bridges to Promise callbacks need a disable comment saying which API requires one.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const call = manualRunner(node.callee);
      if (call !== undefined)
        context.report({ node: node.callee, messageId: "manualRunner", data: { call } });
    },
  }),
});

const sharedWaits = new Map([
  ["Effect", new Set(["cached", "cachedWithTTL", "cachedInvalidateWithTTL"])],
  ["Deferred", new Set(["make", "makeUnsafe"])],
  ["Semaphore", new Set(["make", "makeUnsafe"])],
  ["Latch", new Set(["make", "makeUnsafe"])],
  ["Cache", new Set(["make", "makeWith"])],
  ["RcMap", new Set(["make"])],
]);

const sharedWait = (callee: ESTree.Node) => {
  if (
    callee.type !== "MemberExpression" ||
    callee.computed ||
    callee.object.type !== "Identifier" ||
    callee.property.type !== "Identifier"
  )
    return undefined;
  return sharedWaits.get(callee.object.name)?.has(callee.property.name)
    ? `${callee.object.name}.${callee.property.name}`
    : undefined;
};

const generatorOf = (node: ESTree.Node): ESTree.Node | undefined => {
  if (node.type !== "CallExpression") return undefined;
  const callee = node.callee;
  if (callee.type !== "MemberExpression" || callee.computed) return undefined;
  if (callee.property.type === "Identifier" && callee.property.name === "pipe")
    return generatorOf(callee.object);
  if (
    callee.object.type === "Identifier" &&
    callee.object.name === "Effect" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "gen"
  )
    return node.arguments.find((argument) => argument.type === "FunctionExpression");
  return undefined;
};

const isWorkerInitialization = (fn: ESTree.Node) => {
  const gen = fn.parent;
  if (gen?.type !== "CallExpression") return false;
  let handlers: ESTree.Node = gen;
  while (
    handlers.parent?.type === "MemberExpression" &&
    handlers.parent.parent?.type === "CallExpression"
  )
    handlers = handlers.parent.parent;
  const make = handlers.parent;
  return (
    make?.type === "CallExpression" &&
    make.arguments.length === 2 &&
    make.arguments[1] === handlers &&
    generatorOf(handlers) === fn &&
    make.callee.type === "MemberExpression" &&
    make.callee.property.type === "Identifier" &&
    make.callee.property.name === "make" &&
    make.parent?.type === "ExportDefaultDeclaration"
  );
};

const enclosingFunction = (node: ESTree.Node) => {
  for (let current = node.parent; current !== null; current = current.parent)
    if (
      current.type === "ArrowFunctionExpression" ||
      current.type === "FunctionDeclaration" ||
      current.type === "FunctionExpression"
    )
      return current;
  return undefined;
};

const noSharedWaitInWorkerInitialization = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep in-flight work that several requests can wait on out of a Worker's initialization.",
    },
    messages: {
      sharedWait:
        "{{call}} in a Worker's initialization is shared by every request the isolate serves. A request that waits on it resumes in the I/O context of the request that finished it: its timers can be dropped when that request ends, and its Dynamic Workers count against that request's limit. Create it per call, or keep only settled values.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const call = sharedWait(node.callee);
      if (call === undefined) return;
      const fn = enclosingFunction(node);
      if (fn !== undefined && isWorkerInitialization(fn))
        context.report({ node: node.callee, messageId: "sharedWait", data: { call } });
    },
  }),
});

const runnerOf = (part: ESTree.Node) => {
  const curried = part.type === "CallExpression";
  const runner = manualRunner(curried ? part.callee : part);
  return runner?.endsWith("With") === curried ? runner : undefined;
};

const isFunction = (node: ESTree.Node) =>
  node.type === "ArrowFunctionExpression" ||
  node.type === "FunctionDeclaration" ||
  node.type === "FunctionExpression";

const isCalledAtOnce = (fn: ESTree.Node) =>
  fn.parent?.type === "CallExpression" &&
  fn.parent.callee === fn &&
  !(fn.type === "FunctionExpression" && fn.generator);

const isPipe = (callee: ESTree.Node) =>
  callee.type === "MemberExpression"
    ? !callee.computed && callee.property.type === "Identifier" && callee.property.name === "pipe"
    : callee.type === "Identifier" && callee.name === "pipe";

const madeWhileModuleLoads = (made: ESTree.Node, call: string) => {
  let runs = call.endsWith("Unsafe");
  let insideProgram = false;
  let child = made;
  for (let current = made.parent; current !== null; current = current.parent) {
    if (current.type === "PropertyDefinition" && !current.static) return false;
    if (isFunction(current) && !isCalledAtOnce(current)) {
      if (current.parent === null || generatorOf(current.parent) !== current) return false;
      runs = false;
      insideProgram = true;
    }
    if (current.type === "CallExpression")
      runs ||= [current.callee, ...current.arguments].some((part) => {
        const runner = part === child ? undefined : runnerOf(part);
        return runner !== undefined && (!insideProgram || runner.includes("runSync"));
      });
    child = current;
  }
  return runs;
};

const noSharedWaitInModuleState = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Keep in-flight work that several requests can wait on out of module state.",
    },
    messages: {
      sharedWait:
        "{{call}} in module state is shared by every request the isolate serves. When the request that should finish it ends first, the platform drops its work and every later request waits for nothing. Create it per call, or keep only settled values.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      for (const made of isPipe(node.callee) ? node.arguments : [node.callee]) {
        const call = sharedWait(made);
        if (call !== undefined && madeWhileModuleLoads(made, call))
          context.report({ node: made, messageId: "sharedWait", data: { call } });
      }
    },
  }),
});

const assertedTypeName = (type: ESTree.TSType) => {
  if (type.type !== "TSTypeReference") return undefined;
  const name = type.typeName;
  if (name.type === "Identifier") return name.name;
  if (name.type === "TSQualifiedName") return name.right.name;
  return undefined;
};

const noProofForgery = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Mint authorization proofs only in their proofs module." },
    messages: {
      forged:
        "{{name}} is evidence that a policy check passed. Obtain it from the proofs module that runs the check instead of asserting the type.",
    },
  },
  create: (context) => {
    const check = (node: ESTree.TSAsExpression | ESTree.TSTypeAssertion) => {
      const name = assertedTypeName(node.typeAnnotation);
      if (name !== undefined && name.endsWith("Proof"))
        context.report({ node, messageId: "forged", data: { name } });
    };
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
});

const promiseBridges = new Map([
  ["Effect", new Set(["tryPromise", "promise"])],
  ["Stream", new Set(["fromAsyncIterable", "fromReadableStream"])],
  ["Channel", new Set(["fromAsyncIterable", "fromAsyncIterableArray", "fromReadableStream"])],
]);

const fromEffect = (source: string) =>
  source === "effect" || source.startsWith("effect/") || source.startsWith("@effect/");

const staticKey = (node: ESTree.MemberExpression) => {
  if (!node.computed) return node.property.type === "Identifier" ? node.property.name : undefined;
  const key = node.property;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  if (key.type === "TemplateLiteral" && key.expressions.length === 0)
    return key.quasis[0]?.value.cooked ?? undefined;
  return undefined;
};

const propertyKey = (node: { readonly computed: boolean; readonly key: ESTree.PropertyKey }) => {
  if (node.computed)
    return node.key.type === "Literal" && typeof node.key.value === "string"
      ? node.key.value
      : undefined;
  if (node.key.type === "Identifier") return node.key.name;
  return node.key.type === "Literal" && typeof node.key.value === "string"
    ? node.key.value
    : undefined;
};

const globalObjects = new Set(["window", "globalThis", "self"]);

const aliasDepth = 4;

const pathTo = (pattern: ESTree.Node, name: string): readonly string[] | undefined => {
  if (pattern.type === "Identifier") return pattern.name === name ? [] : undefined;
  if (pattern.type === "AssignmentPattern") return pathTo(pattern.left, name);
  if (pattern.type !== "ObjectPattern") return undefined;
  for (const property of pattern.properties) {
    if (property.type !== "Property") continue;
    const inner = pathTo(property.value, name);
    if (inner === undefined) continue;
    const key = propertyKey(property);
    return key === undefined ? undefined : [key, ...inner];
  }
  return undefined;
};

const restrictedGlobalMembers = (options: {
  readonly description: string;
  readonly message: string;
  readonly restricted: ReadonlyMap<string, ReadonlySet<string>>;
}) => {
  const roots = new Set(options.restricted.keys());
  const member = (holder: string | undefined, key: string | undefined): string | undefined => {
    if (holder !== "global" || key === undefined) return undefined;
    if (globalObjects.has(key)) return "global";
    return roots.has(key) ? key : undefined;
  };
  const isRestricted = (holder: string | undefined, key: string | undefined) =>
    holder !== undefined && key !== undefined && options.restricted.get(holder)?.has(key) === true;

  return defineRule({
    meta: {
      type: "problem",
      docs: { description: options.description },
      messages: { restricted: options.message },
    },
    create: (context) => {
      const source = context.sourceCode;

      const declared = (node: ESTree.Node, name: string) => {
        for (
          let scope: ReturnType<typeof source.getScope> | null = source.getScope(node);
          scope;
          scope = scope.upper
        ) {
          const variable = scope.set.get(name);
          if (variable !== undefined && variable.defs.length > 0) return variable;
        }
        return undefined;
      };

      const denotes = (node: ESTree.Node, depth = 0): string | undefined => {
        if (depth > aliasDepth) return undefined;
        if (
          node.type === "ParenthesizedExpression" ||
          node.type === "TSNonNullExpression" ||
          node.type === "TSAsExpression" ||
          node.type === "TSSatisfiesExpression"
        )
          return denotes(node.expression, depth);
        if (node.type === "MemberExpression")
          return member(denotes(node.object, depth), staticKey(node));
        if (node.type !== "Identifier") return undefined;
        const variable = declared(node, node.name);
        if (variable === undefined) {
          if (globalObjects.has(node.name)) return "global";
          return roots.has(node.name) ? node.name : undefined;
        }
        const [definition, ...others] = variable.defs;
        if (definition === undefined || others.length > 0 || definition.type !== "Variable")
          return undefined;
        const declarator = definition.node;
        const declaration = definition.parent;
        if (
          declarator.type !== "VariableDeclarator" ||
          declaration?.type !== "VariableDeclaration" ||
          declaration.kind !== "const" ||
          declarator.init === null
        )
          return undefined;
        const path = pathTo(declarator.id, node.name);
        if (path === undefined) return undefined;
        return path.reduce<string | undefined>(
          (holder, key) => member(holder, key),
          denotes(declarator.init, depth + 1),
        );
      };

      const report = (node: ESTree.Node, holder: string, key: string) =>
        context.report({ node, messageId: "restricted", data: { name: `${holder}.${key}` } });

      const destructured = (pattern: ESTree.Node, holder: string | undefined) => {
        if (holder === undefined) return;
        if (pattern.type === "AssignmentPattern") return destructured(pattern.left, holder);
        if (pattern.type !== "ObjectPattern") return;
        for (const property of pattern.properties) {
          if (property.type !== "Property") continue;
          const key = propertyKey(property);
          if (key !== undefined && isRestricted(holder, key)) report(property, holder, key);
          else destructured(property.value, member(holder, key));
        }
      };

      return {
        MemberExpression(node) {
          const holder = denotes(node.object);
          const key = staticKey(node);
          if (holder !== undefined && key !== undefined && isRestricted(holder, key))
            report(node, holder, key);
        },
        VariableDeclarator(node) {
          if (node.init !== null) destructured(node.id, denotes(node.init));
        },
      };
    },
  });
};

const noSecureContextApi = restrictedGlobalMembers({
  description: "Keep browser code off APIs that exist only in secure contexts.",
  message:
    "{{name}} is undefined on a plain HTTP origin other than localhost, where a self-hosted dashboard may be served. Call randomUuid from @executor-js/utils/random-uuid or copyText from @executor-js/ui/lib/clipboard instead. Any feature detection for it belongs inside such a helper.",
  restricted: new Map([
    ["crypto", new Set(["randomUUID", "subtle"])],
    ["navigator", new Set(["clipboard"])],
  ]),
});

const noUrlStaticParse = restrictedGlobalMembers({
  description: "Keep code that may run in a browser off URL statics older Safari lacks.",
  message:
    "{{name}} is missing before Safari 18 (URL.parse) and Safari 17 (URL.canParse), so calling it throws before the code around it runs. Call parseUrl or canParseUrl from @executor-js/utils/url instead (packages/apps-next, which ships without workspace dependencies, has its own in src/internal/url.ts).",
  restricted: new Map([["URL", new Set(["parse", "canParse"])]]),
});

const effectBindings = () => {
  const modules = new Map<string, string>();
  const namespaces = new Set<string>();
  const bridges = new Map<string, string>();
  const imported = new Set<string>();
  const moduleOf = (node: ESTree.Node): string | undefined => {
    if (
      node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression" ||
      node.type === "TSNonNullExpression" ||
      node.type === "TSTypeAssertion"
    )
      return moduleOf(node.expression);
    if (node.type === "Identifier") return modules.get(node.name);
    if (
      node.type === "MemberExpression" &&
      node.object.type === "Identifier" &&
      namespaces.has(node.object.name)
    ) {
      const key = staticKey(node);
      return key !== undefined && promiseBridges.has(key) ? key : undefined;
    }
    return undefined;
  };
  const bridgeOf = (callee: ESTree.Node) => {
    if (callee.type === "Identifier") return bridges.get(callee.name);
    if (callee.type !== "MemberExpression") return undefined;
    const module = moduleOf(callee.object);
    const key = staticKey(callee);
    return module !== undefined && key !== undefined && promiseBridges.get(module)?.has(key)
      ? `${module}.${key}`
      : undefined;
  };
  const isEffectValue = (node: ESTree.Node) =>
    (node.type === "Identifier" && (imported.has(node.name) || modules.has(node.name))) ||
    moduleOf(node) !== undefined;
  return { modules, namespaces, bridges, imported, moduleOf, bridgeOf, isEffectValue };
};

const promiseChain = (callee: ESTree.Node, isEffectValue: (node: ESTree.Node) => boolean) => {
  if (callee.type !== "MemberExpression") return undefined;
  const key = staticKey(callee);
  if (key === undefined || !["then", "catch", "finally"].includes(key)) return undefined;
  return isEffectValue(callee.object) ? undefined : `.${key}`;
};

const insideBridge = (node: ESTree.Node, bridgeOf: (callee: ESTree.Node) => string | undefined) => {
  const fn = enclosingFunction(node);
  if (fn === undefined) return false;
  let argument: ESTree.Node = fn;
  if (fn.parent?.type === "Property" && fn.parent.parent?.type === "ObjectExpression")
    argument = fn.parent.parent;
  return (
    argument.parent?.type === "CallExpression" &&
    argument.parent.arguments.includes(argument as ESTree.Expression) &&
    bridgeOf(argument.parent.callee) !== undefined
  );
};

const authoredCodeThroughAdapter = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Wait on Promises only through fromPromise, so an app's own code is timed as the app's.",
    },
    messages: {
      bridge:
        "{{call}} waits on a Promise outside fromPromise. If any function in it can come from an app (a callback, or a method of a value the app passed, such as its cache), use fromPromise(callback, code) so its time is the app's. Otherwise add a disable comment naming the API that is not the app's.",
      wait: "{{call}} waits on a Promise outside fromPromise. If it can be an app's callback or a method of a value the app passed, such as its cache, use fromPromise(callback, code) so its time is the app's. Otherwise add a disable comment naming the API that is not the app's.",
      dynamic:
        "{{module}}[...] picks a member this rule cannot name, so a Promise bridge could hide behind it. Write the member statically.",
      receiver:
        'fromPromise(target.method) calls the method without its object, so a method that uses `this` fails. Pass method(target, "name") instead.',
    },
  },
  create: (context) => {
    const names = effectBindings();
    const record = (local: string, module: string, key: string | undefined, node: ESTree.Node) => {
      if (key === undefined) return;
      if (promiseBridges.get(module)?.has(key)) {
        names.bridges.set(local, `${module}.${key}`);
        context.report({ node, messageId: "bridge", data: { call: `${module}.${key}` } });
      }
    };
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (!fromEffect(source)) return;
        const direct = source.startsWith("effect/") ? source.slice("effect/".length) : undefined;
        for (const specifier of node.specifiers) {
          names.imported.add(specifier.local.name);
          if (specifier.type === "ImportNamespaceSpecifier") {
            if (source === "effect") names.namespaces.add(specifier.local.name);
            else if (direct !== undefined && promiseBridges.has(direct))
              names.modules.set(specifier.local.name, direct);
            continue;
          }
          if (specifier.type !== "ImportSpecifier") continue;
          const imported =
            specifier.imported.type === "Identifier"
              ? specifier.imported.name
              : String(specifier.imported.value);
          if (source === "effect" && promiseBridges.has(imported))
            names.modules.set(specifier.local.name, imported);
          else if (direct !== undefined) record(specifier.local.name, direct, imported, specifier);
        }
      },
      VariableDeclarator(node) {
        if (node.init === null) return;
        const module = names.moduleOf(node.init);
        if (module === undefined) return;
        if (node.id.type === "Identifier") names.modules.set(node.id.name, module);
        if (node.id.type !== "ObjectPattern") return;
        for (const property of node.id.properties) {
          if (property.type !== "Property") continue;
          const key =
            property.key.type === "Identifier" && !property.computed
              ? property.key.name
              : property.key.type === "Literal" && typeof property.key.value === "string"
                ? property.key.value
                : undefined;
          const local =
            property.value.type === "Identifier"
              ? property.value.name
              : property.value.type === "AssignmentPattern" &&
                  property.value.left.type === "Identifier"
                ? property.value.left.name
                : undefined;
          if (key === undefined)
            context.report({ node: property, messageId: "dynamic", data: { module } });
          else if (local !== undefined) record(local, module, key, property);
        }
      },
      MemberExpression(node) {
        const module = names.moduleOf(node.object);
        if (module === undefined) return;
        const key = staticKey(node);
        if (key === undefined) {
          context.report({ node, messageId: "dynamic", data: { module } });
          return;
        }
        if (promiseBridges.get(module)?.has(key))
          context.report({ node, messageId: "bridge", data: { call: `${module}.${key}` } });
      },
      CallExpression(node) {
        const callee = node.callee;
        const [first] = node.arguments;
        if (
          callee.type === "Identifier" &&
          callee.name === "fromPromise" &&
          first?.type === "MemberExpression"
        )
          context.report({ node: first, messageId: "receiver" });
        const chain = promiseChain(callee, names.isEffectValue);
        if (chain !== undefined && !insideBridge(node, names.bridgeOf))
          context.report({ node: callee, messageId: "wait", data: { call: chain } });
      },
      AwaitExpression(node) {
        if (!insideBridge(node, names.bridgeOf))
          context.report({ node, messageId: "wait", data: { call: "await" } });
      },
      ForOfStatement(node) {
        if (node.await && !insideBridge(node, names.bridgeOf))
          context.report({ node, messageId: "wait", data: { call: "for await" } });
      },
    };
  },
});

function* chainCalls(node: ESTree.Node): Generator<ESTree.CallExpression> {
  let current: ESTree.Node = node;
  while (current.type === "CallExpression") {
    yield current;
    const callee: ESTree.Node = current.callee;
    if (callee.type !== "MemberExpression") return;
    current = callee.object;
  }
}

const chainRoot = (node: ESTree.CallExpression) => {
  let current: ESTree.Node = node;
  for (;;) {
    const member: ESTree.Node | null = current.parent;
    if (member?.type !== "MemberExpression" || member.object !== current) return current;
    const call: ESTree.Node | null = member.parent;
    if (call?.type !== "CallExpression" || call.callee !== member) return current;
    current = call;
  }
};

const isMethodCall = (node: ESTree.CallExpression, method: string, argument: RegExp) =>
  node.callee.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === method &&
  node.arguments[0]?.type === "Identifier" &&
  argument.test(node.arguments[0].name);

const pipesRequireAccount = (node: ESTree.CallExpression) =>
  node.callee.type === "MemberExpression" &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === "pipe" &&
  node.arguments.some(
    (argument) =>
      argument.type === "MemberExpression" &&
      argument.object.type === "Identifier" &&
      argument.object.name === "requireAccount",
  );

const accountMiddlewareThroughHelper = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Declare account endpoints only through requireAccount." },
    messages: {
      bare: "Use endpoint.pipe(requireAccount.<action>): it checks that the endpoint decodes an `account` path parameter, which {{name}} reads.",
      action:
        "requireAccount sets this endpoint's RequiredAction from its account middleware; do not annotate it separately.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      if (isMethodCall(node, "middleware", /^RequireAccount[A-Z]/)) {
        const argument = node.arguments[0];
        if (argument?.type === "Identifier")
          context.report({ node, messageId: "bare", data: { name: argument.name } });
        return;
      }
      if (!isMethodCall(node, "annotate", /^RequiredAction$/)) return;
      if ([...chainCalls(chainRoot(node))].some(pipesRequireAccount))
        context.report({ node, messageId: "action" });
    },
  }),
});

const exportableFlags = /^[dg]*uy?$/u;

const exportableSchemaPattern = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Give Schema.isPattern a RegExp that Effect can export to JSON Schema.",
    },
    messages: {
      notExported:
        "Effect leaves this pattern out of JSON Schema and OpenAPI documents: it exports only Unicode RegExps whose other flags are d, g or y. Add the u flag (write both letter cases instead of i) and check the RegExp still matches the same strings.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const callee = node.callee;
      const name =
        callee.type === "Identifier"
          ? callee.name
          : callee.type === "MemberExpression" &&
              !callee.computed &&
              callee.property.type === "Identifier"
            ? callee.property.name
            : undefined;
      const pattern = node.arguments[0];
      if (
        name === "isPattern" &&
        pattern?.type === "Literal" &&
        "regex" in pattern &&
        pattern.regex !== undefined &&
        !exportableFlags.test(pattern.regex.flags)
      )
        context.report({ node: pattern, messageId: "notExported" });
    },
  }),
});

const isStdioFd = (node: ESTree.Node) =>
  node.type === "MemberExpression" &&
  !node.computed &&
  node.property.type === "Identifier" &&
  node.property.name === "fd" &&
  node.object.type === "MemberExpression" &&
  !node.object.computed &&
  node.object.property.type === "Identifier" &&
  (node.object.property.name === "stdout" || node.object.property.name === "stderr") &&
  node.object.object.type === "Identifier" &&
  node.object.object.name === "process";

const namesStdio = (node: ESTree.Node | undefined) =>
  node !== undefined &&
  ((node.type === "Literal" &&
    (node.value === 1 ||
      node.value === 2 ||
      node.value === "/dev/stdout" ||
      node.value === "/dev/stderr")) ||
    isStdioFd(node));

const syncWrites = new Set(["writeSync", "writeFileSync", "appendFileSync"]);

const noSyncStdioWrite = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Write stdout and stderr through a stream, never synchronously." },
    messages: {
      syncStdio:
        "{{call}} to stdout or stderr waits for its reader. A pipe nobody reads blocks it for good: on Windows always, and on Linux and macOS when the process never opened that stream. The process then cannot answer or exit, as the local server's exit line once did. Write through the process's output stream (processOutput in the local CLI), which waits without blocking.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const callee = node.callee;
      const name =
        callee.type === "Identifier"
          ? callee.name
          : callee.type === "MemberExpression" &&
              !callee.computed &&
              callee.property.type === "Identifier"
            ? callee.property.name
            : undefined;
      if (name !== undefined && syncWrites.has(name) && namesStdio(node.arguments[0]))
        context.report({ node, messageId: "syncStdio", data: { call: name } });
    },
  }),
});

const isImportMetaUrl = (node: ESTree.Node | undefined) =>
  node !== undefined &&
  node.type === "MemberExpression" &&
  !node.computed &&
  node.object.type === "MetaProperty" &&
  node.property.type === "Identifier" &&
  node.property.name === "url";

const noFileUrlPathname = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Turn a module's file URL into a path with fileURLToPath, never by hand.",
    },
    messages: {
      pathname:
        "A file URL's pathname is /C:/... on Windows, so a path made from it cannot be opened there; the app host once failed every deploy on Windows this way. Use fileURLToPath (node:url) or Path.fromFileUrl.",
      template:
        "A module's URL compared with `file://${path}` never matches on Windows (backslashes, a drive letter) or when the path needs escaping. Compare with pathToFileURL(path).href (node:url).",
    },
  },
  create: (context) => {
    const source = context.sourceCode;

    const constInit = (node: ESTree.Node & { readonly name: string }) => {
      for (
        let scope: ReturnType<typeof source.getScope> | null = source.getScope(node);
        scope;
        scope = scope.upper
      ) {
        const variable = scope.set.get(node.name);
        if (variable === undefined || variable.defs.length === 0) continue;
        const [definition, ...others] = variable.defs;
        if (definition === undefined || others.length > 0 || definition.type !== "Variable")
          return undefined;
        const declarator = definition.node;
        const declaration = definition.parent;
        if (
          declarator.type !== "VariableDeclarator" ||
          declaration?.type !== "VariableDeclaration" ||
          declaration.kind !== "const" ||
          declarator.id.type !== "Identifier" ||
          declarator.init === null
        )
          return undefined;
        return declarator.init;
      }
      return undefined;
    };

    const isFileUrl = (node: ESTree.Node, depth = 0): boolean => {
      if (depth > aliasDepth) return false;
      if (
        node.type === "ParenthesizedExpression" ||
        node.type === "TSNonNullExpression" ||
        node.type === "TSAsExpression" ||
        node.type === "TSSatisfiesExpression"
      )
        return isFileUrl(node.expression, depth);
      if (isImportMetaUrl(node)) return true;
      if (node.type === "NewExpression")
        return (
          node.callee.type === "Identifier" &&
          node.callee.name === "URL" &&
          node.arguments.some((argument) => isImportMetaUrl(argument as ESTree.Node))
        );
      if (node.type !== "Identifier") return false;
      const init = constInit(node);
      return init !== undefined && isFileUrl(init, depth + 1);
    };

    return {
      MemberExpression(node) {
        if (
          node.computed ||
          node.property.type !== "Identifier" ||
          node.property.name !== "pathname"
        )
          return;
        if (isFileUrl(node.object)) context.report({ node, messageId: "pathname" });
      },
      BinaryExpression(node) {
        const fileTemplate = (side: ESTree.Node) =>
          side.type === "TemplateLiteral" &&
          side.expressions.length > 0 &&
          side.quasis[0]?.value.raw === "file://";
        const left = node.left as ESTree.Node;
        const right = node.right as ESTree.Node;
        if (
          (isImportMetaUrl(left) && fileTemplate(right)) ||
          (isImportMetaUrl(right) && fileTemplate(left))
        )
          context.report({ node, messageId: "template" });
      },
    };
  },
});

const commentDirectivePattern =
  /^\s*(?:oxlint-(?:disable|enable)|eslint-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck|check)|prettier-ignore|oxfmt-ignore|biome-ignore|deno-lint-ignore|v8 ignore|c8 ignore|istanbul ignore|@__PURE__|@__NO_SIDE_EFFECTS__|\/ <reference|@jsx)/;

const commentLicensePattern =
  /SPDX-License-Identifier|Copyright\s+(?:\(c\)|©|\d{4})|Licensed under/i;

const commentReferencePattern =
  /https?:\/\/\S+|RFC\s*\d+|(?!UsefulSoftwareCo\/)[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+#\d+/i;

const commentExternalPattern = /^\s*(?:\*\s*)?external:/im;

const isAllowedCommentText = (text: string) =>
  commentLicensePattern.test(text) ||
  commentReferencePattern.test(text) ||
  commentExternalPattern.test(text);

const isPublicJsdoc = (value: string) => value.startsWith("*") && !value.startsWith("**");

const isAdjacentLineComment = (
  sourceText: string,
  previous: ESTree.Comment,
  current: ESTree.Comment,
) => {
  const between = sourceText.slice(previous.range[1], current.range[0]);
  return /^\r?\n[ \t]*$/.test(between);
};

const noComments = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow prose comments outside tooling directives, licenses, external references, and public API contract JSDoc.",
    },
    schema: [
      {
        type: "object",
        properties: { allowJsdoc: { type: "boolean" } },
        additionalProperties: false,
      },
    ],
    messages: {
      noComments:
        "Avoid prose comments. Express intent through clear names, types, or checks. Allowed: tooling directives, license headers, public SDK/apps contract JSDoc, URLs/RFCs/upstream issues, or 'external: <reason>' for non-obvious external platform constraints.",
    },
  },
  create: (context) => {
    const rawOptions = context.options[0];
    const allowJsdoc =
      typeof rawOptions === "object" &&
      rawOptions !== null &&
      "allowJsdoc" in rawOptions &&
      rawOptions.allowJsdoc === true;

    return {
      Program() {
        const sourceText = context.sourceCode.text;
        const comments = context.sourceCode.getAllComments();
        for (let i = 0; i < comments.length; i++) {
          const comment = comments[i]!;
          if (comment.type === "Shebang") continue;
          if (commentDirectivePattern.test(comment.value)) continue;
          if (comment.type === "Block") {
            if (allowJsdoc && isPublicJsdoc(comment.value)) continue;
            if (isAllowedCommentText(comment.value)) continue;
            context.report({ node: comment, messageId: "noComments" });
            continue;
          }
          const group: ESTree.Comment[] = [comment];
          while (i + 1 < comments.length) {
            const next = comments[i + 1]!;
            if (
              next.type !== "Line" ||
              commentDirectivePattern.test(next.value) ||
              !isAdjacentLineComment(sourceText, group[group.length - 1]!, next)
            )
              break;
            group.push(next);
            i++;
          }
          const combined = group.map((entry) => entry.value).join("\n");
          if (isAllowedCommentText(combined)) continue;
          context.report({ node: group[0]!, messageId: "noComments" });
        }
      },
    };
  },
});

const memberPath = (node: ESTree.Node): string | undefined => {
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "CallExpression") return memberPath(node.callee);
  if (node.type === "MemberExpression") {
    const object = memberPath(node.object);
    if (object === undefined) return undefined;
    if (!node.computed && node.property.type === "Identifier")
      return `${object}.${node.property.name}`;
    if (
      node.computed &&
      node.property.type === "Literal" &&
      typeof node.property.value === "string"
    )
      return `${object}.${node.property.value}`;
  }
  return undefined;
};

const lastSegments = (path: string, count: number) => path.split(".").slice(-count).join(".");

const banned = (
  table: ReadonlyArray<readonly [RegExp, string]>,
  path: string | undefined,
): string | undefined =>
  path === undefined ? undefined : table.find(([pattern]) => pattern.test(path))?.[1];

const settleAdvice =
  "Wait on a settle signal instead: host.clock.advance for time, host.clock.fork to start work that waits on the clock, host.background.run for background jobs, or an explicit completion the product exposes.";

const waitingCalls: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /^(?:globalThis\.|window\.)?(?:setTimeout|setInterval|setImmediate)$/,
    `Timers wait on wall-clock time. ${settleAdvice}`,
  ],
  [
    /^(?:timers\.|timersPromises\.)?(?:setTimeout|setInterval|scheduler\.wait)$/,
    `Timers wait on wall-clock time. ${settleAdvice}`,
  ],
  [
    /(?:^|\.)Effect\.(?:sleep|delay)$/,
    `Effect.sleep and Effect.delay wait in a test. ${settleAdvice}`,
  ],
  [
    /(?:^|\.)TestClock\.(?:adjust|setTime)$/,
    "TestClock.adjust skips the barrier that waits for sleeps to register. Use host.clock.advance.",
  ],
  [
    /^vi\.(?:useFakeTimers|advanceTimersByTime|advanceTimersToNextTimer|runAllTimers|runOnlyPendingTimers|setSystemTime)$/,
    "Fake timers are a second clock. Use the controlled clock: host.clock.advance.",
  ],
  [
    /^vi\.(?:waitFor|waitUntil)$/,
    `Polling until a condition holds is a timing assertion. ${settleAdvice}`,
  ],
  [/^expect\.poll$/, `expect.poll retries an assertion until a deadline. ${settleAdvice}`],
  [
    /(?:^|\.)Effect\.(?:repeat|repeatOrElse|schedule|scheduleFrom)$/,
    `Repeating until something changes is polling. ${settleAdvice}`,
  ],
  [
    /(?:^|\.)Effect\.(?:fork|forkChild|forkDaemon|forkDetach|forkScoped|forkIn|runFork)$/,
    "A raw fork lets the clock advance before the forked request starts. Use host.clock.fork, which returns once the work has sent its request.",
  ],
  [
    /(?:^|\.)waitForTimeout$/,
    "page.waitForTimeout is a fixed wait. Wait for the state itself with a web-first assertion after the settled revision, or advance page.clock.",
  ],
  [
    /(?:^|\.)waitForFunction$/,
    "waitForFunction polls a predicate in the page. Wait for the page's settle marks (web.settled, or a checkpoint) and then for the state itself with a locator.",
  ],
  [
    /(?:^|\.)waitForLoadState$/,
    "waitForLoadState waits on network activity, which never settles with live queries or MCP streams. Wait for data-hydrated and the settled revision instead.",
  ],
  [
    /(?:^|\.)waitForNetworkIdle$/,
    "Network idle never settles with live queries or MCP streams. Wait for the settled revision instead.",
  ],
];

const noTestWaiting = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Tests never sleep, poll, or wait on wall-clock time or network idleness.",
    },
    messages: {
      waiting: "{{advice}}",
      networkIdle:
        "'networkidle' never settles with live queries or MCP streams. Wait for data-hydrated and the settled revision instead.",
      polling: `A loop that awaits until something changes is polling. ${settleAdvice}`,
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const advice = banned(waitingCalls, memberPath(node.callee));
      if (advice !== undefined)
        context.report({ node: node.callee, messageId: "waiting", data: { advice } });
    },
    Literal(node) {
      if (node.value === "networkidle") context.report({ node, messageId: "networkIdle" });
    },
    "WhileStatement, DoWhileStatement, ForStatement"(node: ESTree.Node) {
      if (
        node.type !== "WhileStatement" &&
        node.type !== "DoWhileStatement" &&
        node.type !== "ForStatement"
      )
        return;
      const text = context.sourceCode.getText(node.body);
      if (/\bawait\b|\byield\*/.test(text)) context.report({ node, messageId: "polling" });
    },
  }),
});

const wallClockCalls: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /^Date\.now$/,
    "Date.now reads the wall clock. Read host.clock.now, and assert on normalised times.",
  ],
  [
    /^performance\.now$/,
    "performance.now reads the wall clock. Tests never measure elapsed time; assert on settled state.",
  ],
  [
    /^process\.hrtime(?:\.bigint)?$/,
    "process.hrtime reads the wall clock. Tests never measure elapsed time; assert on settled state.",
  ],
  [
    /^Math\.random$/,
    'Math.random is unseeded. Derive values from the printed run seed (inject("labSeed")) or a fixed seed.',
  ],
  [
    /^(?:globalThis\.)?crypto\.(?:randomUUID|getRandomValues)$/,
    "Random ids differ every run. Use fixed values, or let the product mint ids and assert on normalised output.",
  ],
  [
    /(?:^|\.)Clock\.currentTimeMillis$/,
    "Read time through host.clock.now so the test and the host share one clock.",
  ],
];

const noTestWallClock = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Tests read time and randomness only from the harness." },
    messages: {
      wallClock: "{{advice}}",
      newDate:
        "new Date() reads the wall clock. Read host.clock.now, and assert on normalised times.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const advice = banned(wallClockCalls, memberPath(node.callee));
      if (advice !== undefined)
        context.report({ node: node.callee, messageId: "wallClock", data: { advice } });
    },
    NewExpression(node) {
      if (
        node.callee.type === "Identifier" &&
        node.callee.name === "Date" &&
        node.arguments.length === 0
      )
        context.report({ node, messageId: "newDate" });
    },
  }),
});

const testRunners =
  /^(?:it|test|describe|suite|bench)(?:\.(?:effect|scoped|live|scopedLive|layer|prop|each|concurrent|sequential|serial|parallel|for))*$/;
const timeoutOrRetryCalls: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /(?:^|\.)Effect\.(?:timeout|timeoutOption|timeoutOrElse|timeoutFail|timeoutTo)$/,
    "A timeout in a test turns slowness into a different result. Hangs are caught by the runner's hang detector; assert on settled state.",
  ],
  [
    /(?:^|\.)Effect\.(?:retry|retryOrElse)$/,
    "Retries hide flakiness. A test that needs a retry has a race; fix the race.",
  ],
  [
    /^vi\.setConfig$/,
    "Per-test runner settings (timeouts, retries) are fixed in vitest.config.ts.",
  ],
  [
    /^(?:test|it)\.setTimeout$|^this\.timeout$/,
    "Per-test timeouts are not allowed. Hangs are caught by the runner's hang detector.",
  ],
  [
    /(?:^|\.)describe\.configure$/,
    "Per-suite retries and timeouts are not allowed; they are fixed in the runner configuration.",
  ],
];

const noTestTimeoutOrRetry = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Tests carry no per-test timeouts and no retries." },
    messages: {
      banned: "{{advice}}",
      option:
        "A per-test {{name}} option is not allowed. Timeouts only detect hangs and live in vitest.config.ts; retries are never allowed because they hide races.",
      numberTimeout:
        "A numeric timeout argument is a per-test timeout. Hangs are caught by the runner's hang detector; remove it.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const path = memberPath(node.callee);
      const advice = banned(timeoutOrRetryCalls, path);
      if (advice !== undefined)
        return context.report({ node: node.callee, messageId: "banned", data: { advice } });
      if (path === undefined || !testRunners.test(path)) return;
      for (const argument of node.arguments) {
        if (argument.type === "Literal" && typeof argument.value === "number")
          context.report({ node: argument, messageId: "numberTimeout" });
        if (argument.type !== "ObjectExpression") continue;
        for (const property of argument.properties)
          if (
            property.type === "Property" &&
            property.key.type === "Identifier" &&
            ["timeout", "repeats"].includes(property.key.name)
          )
            context.report({
              node: property,
              messageId: "option",
              data: { name: property.key.name },
            });
      }
    },
    Property(node) {
      if (
        node.key.type === "Identifier" &&
        ["retry", "retries"].includes(node.key.name) &&
        !(node.value.type === "Literal" && node.value.value === 0)
      )
        context.report({ node, messageId: "option", data: { name: node.key.name } });
    },
  }),
});

const skipOrFocus =
  /^(?:(?:it|test|describe|suite|bench)(?:\.[A-Za-z]+)*\.(?:skip|only|todo|skipIf|runIf|fixme|fails|fail)|xit|xtest|xdescribe|fit|fdescribe)$/;

const noSkippedOrFocusedTests = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Committed tests are never skipped, focused, conditional, or todo." },
    messages: {
      skipOrFocus:
        "{{name}} changes which tests run. Every committed test runs on every run: delete a test that no longer guards behavior, and fix a failing one.",
    },
  },
  create: (context) => ({
    MemberExpression(node) {
      if (node.parent?.type === "MemberExpression" && node.parent.object === node) return;
      const path = memberPath(node);
      if (path !== undefined && skipOrFocus.test(path))
        context.report({ node, messageId: "skipOrFocus", data: { name: path } });
    },
    Identifier(node) {
      if (
        skipOrFocus.test(node.name) &&
        node.parent?.type === "CallExpression" &&
        node.parent.callee === node
      )
        context.report({ node, messageId: "skipOrFocus", data: { name: node.name } });
    },
  }),
});

const noPixelAssertions = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Tests assert on structure, never on pixels." },
    messages: {
      pixels:
        "{{name}} compares pixels, which differ across fonts, GPUs and hosts. Assert on an ARIA snapshot or normalised data, and attach screenshots as evidence only.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const path = memberPath(node.callee);
      if (path === undefined) return;
      const name = lastSegments(path, 1);
      if (["toHaveScreenshot", "toMatchScreenshot", "toMatchImageSnapshot"].includes(name))
        context.report({ node: node.callee, messageId: "pixels", data: { name } });
    },
  }),
});

const journeyOwnedImports: Readonly<Record<string, string>> = {
  playwright:
    "Journeys drive the browser through the harness's web driver, which owns the context, the settle wait and the evidence.",
  "playwright-core":
    "Journeys drive the browser through the harness's web driver, which owns the context, the settle wait and the evidence.",
  "@playwright/test":
    "Journeys run under bun run journeys, never the Playwright test runner, so there are no retries, projects or fixtures to configure.",
};

const harnessDrivers = new Set([
  "startLocal",
  "launchBrowser",
  "openBrowser",
  "openCli",
  "openAgent",
]);

const journeyThroughHarness = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Journeys get their instance and drivers from journey(), so each belongs to one journey and leaves evidence.",
    },
    messages: {
      imported: "{{advice}}",
      driver:
        "{{name}} would start an instance or driver this journey does not own. Take local, web, cli and mcp from the journey() body instead.",
      registered:
        "Declare a journey with journey(declaration, body) from journeys/src/implementation/harness.ts; {{name}} would run without its declaration, isolation and evidence.",
      screenshot:
        "Screenshots are taken at a declared checkpoint, stamped and kept as evidence, and never compared. Call web.checkpoint instead.",
      budget:
        "A per-step {{name}} makes a slow host fail a correct journey, or retries one that is wrong. The drivers' hang detection is the only time limit.",
    },
  },
  create: (context) => ({
    Property(node) {
      if (node.key.type === "Identifier" && ["timeout", "retries", "retry"].includes(node.key.name))
        context.report({ node, messageId: "budget", data: { name: node.key.name } });
    },
    ImportDeclaration(node) {
      const source = String(node.source.value);
      const advice = journeyOwnedImports[source];
      if (advice !== undefined) context.report({ node, messageId: "imported", data: { advice } });
      if (source !== "@executor-js/lab") return;
      for (const specifier of node.specifiers)
        if (
          specifier.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          harnessDrivers.has(specifier.imported.name)
        )
          context.report({
            node: specifier,
            messageId: "driver",
            data: { name: specifier.imported.name },
          });
    },
    CallExpression(node) {
      const path = memberPath(node.callee);
      if (path === undefined) return;
      if (/^(?:it|test|describe)(?:\.\w+)?$/.test(path))
        context.report({ node: node.callee, messageId: "registered", data: { name: path } });
      if (lastSegments(path, 1) === "screenshot")
        context.report({ node: node.callee, messageId: "screenshot" });
    },
  }),
});

const freshConnectionsAdvice =
  "A harness client that keeps connections alive can send a request after an idle period on a connection the server is closing, and be reset (lab/src/implementation/fresh-connections.ts).";

const objectHasProperty = (node: ESTree.Node | undefined, name: string, value?: unknown) =>
  node !== undefined &&
  node.type === "ObjectExpression" &&
  node.properties.some(
    (property) =>
      (property.type === "Property" &&
        property.key.type === "Identifier" &&
        property.key.name === name &&
        (value === undefined ||
          (property.value.type === "Literal" && property.value.value === value))) ||
      (property.type === "SpreadElement" &&
        property.argument.type === "Identifier" &&
        property.argument.name === name),
  );

const everyBranchHas = (node: ESTree.Node | undefined, name: string): boolean =>
  node !== undefined &&
  (node.type === "ConditionalExpression"
    ? everyBranchHas(node.consequent, name) && everyBranchHas(node.alternate, name)
    : objectHasProperty(node, name));

const nodeHttpModules = new Set(["node:http", "node:https", "http", "https"]);

const nodeHttpCall = (path: string, bound: ReadonlySet<string>) =>
  bound.has(path) ||
  (/\.(?:request|get)$/u.test(path) && bound.has(path.replace(/(?:request|get)$/u, "")));

const objectSpreads = (node: ESTree.Node | undefined, name: string) =>
  node !== undefined &&
  node.type === "ObjectExpression" &&
  node.properties.some(
    (property) =>
      property.type === "Property" &&
      property.value.type === "ObjectExpression" &&
      objectHasProperty(property.value, name),
  );

const harnessRequestsOnFreshConnections = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "The harness's own HTTP clients send every request on a connection of its own, through lab's fresh-connection helper.",
    },
    messages: {
      fetch: "{{name}} uses fetch's shared keep-alive pool. Call freshConnectionFetch. {{why}}",
      layer:
        "FetchHttpClient.layer uses fetch's shared keep-alive pool. Provide freshConnectionHttpClient. {{why}}",
      transport:
        "This MCP transport would use fetch's shared keep-alive pool. Pass fetch: freshConnectionFetch. {{why}}",
      node: "{{name}} without agent: false reuses Node's keep-alive global agent. Pass agent: false. {{why}}",
      route:
        "route.fetch reuses Playwright's keep-alive connections. Pass stylesheetFetch(request), or headers that spread freshConnectionHeaders. {{why}}",
      client:
        "{{name}} builds an HTTP client outside lab's fresh-connection helper. Use freshConnectionFetch or freshConnectionHttpClient. {{why}}",
    },
  },
  create: (context) => {
    const nodeHttp = new Set<string>();
    return {
      ImportDeclaration(node) {
        const source = String(node.source.value);
        if (nodeHttpModules.has(source))
          for (const specifier of node.specifiers) {
            if (specifier.type !== "ImportSpecifier") nodeHttp.add(`${specifier.local.name}.`);
            else if (
              specifier.imported.type === "Identifier" &&
              ["request", "get"].includes(specifier.imported.name)
            )
              nodeHttp.add(specifier.local.name);
          }
        if (source === "undici" || source === "@effect/platform-node/NodeHttpClient")
          context.report({
            node,
            messageId: "client",
            data: { name: source, why: freshConnectionsAdvice },
          });
      },
      MemberExpression(node) {
        if (memberPath(node) === "FetchHttpClient.layer")
          context.report({ node, messageId: "layer", data: { why: freshConnectionsAdvice } });
      },
      NewExpression(node) {
        const path = memberPath(node.callee);
        if (
          (path === "StreamableHTTPClientTransport" || path === "SSEClientTransport") &&
          !everyBranchHas(node.arguments[1], "fetch")
        )
          context.report({ node, messageId: "transport", data: { why: freshConnectionsAdvice } });
      },
      CallExpression(node) {
        const path = memberPath(node.callee);
        if (path === "fetch" || path === "globalThis.fetch")
          context.report({
            node: node.callee,
            messageId: "fetch",
            data: { name: path, why: freshConnectionsAdvice },
          });
        if (
          path !== undefined &&
          nodeHttpCall(path, nodeHttp) &&
          !node.arguments.some((argument) => objectHasProperty(argument, "agent", false))
        )
          context.report({
            node: node.callee,
            messageId: "node",
            data: { name: path, why: freshConnectionsAdvice },
          });
        if (
          path === "route.fetch" &&
          !objectSpreads(node.arguments[0], "freshConnectionHeaders") &&
          !(
            node.arguments[0]?.type === "CallExpression" &&
            memberPath(node.arguments[0].callee) === "stylesheetFetch"
          )
        )
          context.report({
            node: node.callee,
            messageId: "route",
            data: { why: freshConnectionsAdvice },
          });
      },
    };
  },
});

const infrastructureFile = /^(.*\/src\/)infrastructure\/(.+)$/u;

const oneNamePerLayer = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "A deployed host's infrastructure/ and implementation/ never share a filename.",
    },
    messages: {
      shared:
        "src/implementation/{{name}} exists too. A file in infrastructure/ provisions or binds what one in implementation/ does, and a shared name makes every import ambiguous to a reader; name this one after what it provisions.",
    },
  },
  create: (context) => ({
    Program(node) {
      const match = infrastructureFile.exec(context.filename.split("\\").join("/"));
      if (match !== null && existsSync(`${match[1]}implementation/${match[2]}`))
        context.report({ node, messageId: "shared", data: { name: match[2] ?? "" } });
    },
  }),
});

const loadingAdvice =
  "A page reads as settled only while nothing it waits for is in flight, so a journey would read it mid-load (packages/ui/src/implementation/hooks/settle.ts).";

const streamPath = (node: ESTree.Node | undefined): boolean => {
  if (node === undefined || node.type !== "CallExpression") return false;
  const path = memberPath(node.callee);
  if (path?.startsWith("Stream.")) return true;
  return (
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "pipe" &&
    streamPath(node.callee.object)
  );
};

const effectValue = (node: ESTree.Node | null | undefined): boolean => {
  if (node === null || node === undefined) return false;
  if (node.type !== "CallExpression") return false;
  if (node.callee.type === "Identifier") return true;
  const path = memberPath(node.callee);
  if (path?.startsWith("Effect.") || path?.startsWith("get.result")) return true;
  return (
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "pipe" &&
    effectValue(node.callee.object)
  );
};

const returnsEffect = (node: ESTree.Node | undefined): boolean => {
  if (node === undefined) return false;
  if (node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression")
    return effectValue(node);
  if (node.body === null) return false;
  if (node.body.type !== "BlockStatement") return effectValue(node.body);
  const returned: Array<ESTree.Node | null | undefined> = [];
  const visit = (statement: ESTree.Node) => {
    if (statement.type === "ReturnStatement") returned.push(statement.argument);
    else if (statement.type === "IfStatement") {
      visit(statement.consequent);
      if (statement.alternate) visit(statement.alternate);
    } else if (statement.type === "BlockStatement") statement.body.forEach(visit);
  };
  node.body.body.forEach(visit);
  return returned.some(effectValue);
};

const loadingKind = (node: ESTree.CallExpression) => {
  const path = memberPath(node.callee);
  if (path === undefined) return undefined;
  if (path.endsWith("Client.query")) return "query";
  if (path === "BrowserAtoms.atom" || path === "runtime.atom" || path.endsWith(".runtime.atom"))
    return streamPath(node.arguments[0]) ? undefined : "fetch";
  if (path === "Atom.make" && returnsEffect(node.arguments[0])) return "effect";
  return undefined;
};

const throughSettles = (start: ESTree.Node) => {
  let node = start;
  for (;;) {
    const parent = node.parent;
    if (parent === null || parent === undefined) return false;
    if (parent.type === "CallExpression" && parent.arguments.includes(node as never)) {
      if (memberPath(parent.callee) === "settles") return true;
      node = parent;
      continue;
    }
    if (
      parent.type === "MemberExpression" &&
      parent.object === node &&
      parent.parent?.type === "CallExpression" &&
      parent.parent.callee === parent
    ) {
      const call = parent.parent;
      if (
        !parent.computed &&
        parent.property.type === "Identifier" &&
        parent.property.name === "pipe" &&
        call.arguments.some(
          (argument) => argument.type === "Identifier" && argument.name === "settles",
        )
      )
        return true;
      node = call;
      continue;
    }
    return false;
  }
};

const promiseMode = (node: ESTree.Node | undefined) =>
  node !== undefined &&
  node.type === "ObjectExpression" &&
  node.properties.some(
    (property) =>
      property.type === "Property" &&
      property.key.type === "Identifier" &&
      property.key.name === "mode" &&
      property.value.type === "Literal" &&
      (property.value.value === "promise" || property.value.value === "promiseExit"),
  );

const loadingCountsAsSettling = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Every atom that loads in a dashboard passes through settles where it is made, every mutation called as a promise through useSettled, every Effect run as a promise through runSettled, and every navigation that leaves the document through leaveDocument.",
    },
    messages: {
      query:
        "{{name}} makes a query that does not pass through settles. Add settles to its pipe. {{why}}",
      fetch:
        "{{name}} makes an atom from a browser fetch that does not pass through settles. Wrap it in settles. {{why}}",
      effect:
        "Atom.make from an Effect makes a loading atom that does not pass through settles. Wrap it in settles. {{why}}",
      mutation:
        "useAtomSet in promise mode is not counted as settling until it and what follows have finished. Wrap it in useSettled. {{why}}",
      run: "{{name}} runs work the page waits on without counting it as settling until it finishes. Call runSettled. {{why}}",
      leave:
        "{{name}} leaves the document without counting it as settling until it unloads. Call leaveDocument((here) => here.{{verb}}(...)). {{why}}",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const kind = loadingKind(node);
      if (kind !== undefined && !throughSettles(node))
        context.report({
          node: node.callee,
          messageId: kind,
          data: { name: memberPath(node.callee) ?? "This call", why: loadingAdvice },
        });
      const run = memberPath(node.callee);
      if (run === "Effect.runPromise" || run === "Effect.runPromiseExit")
        context.report({
          node: node.callee,
          messageId: "run",
          data: { name: run, why: loadingAdvice },
        });
      const leaving = memberPath(node.callee) ?? "";
      const verb = /^(?:window\.)?location\.(assign|replace|reload)$/u.exec(leaving)?.[1];
      if (verb !== undefined)
        context.report({
          node: node.callee,
          messageId: "leave",
          data: { name: leaving, verb, why: loadingAdvice },
        });
      if (
        memberPath(node.callee) === "useAtomSet" &&
        promiseMode(node.arguments[1]) &&
        !(
          node.parent?.type === "CallExpression" &&
          memberPath(node.parent.callee) === "useSettled" &&
          node.parent.arguments.includes(node as never)
        )
      )
        context.report({ node: node.callee, messageId: "mutation", data: { why: loadingAdvice } });
    },
  }),
});

const browserOpenings = new Set(["newContext", "newPage", "launchPersistentContext"]);

const openedFromContext = (node: ESTree.MemberExpression) =>
  node.property.type === "Identifier" &&
  node.property.name === "newPage" &&
  /context$/iu.test(memberPath(node.object) ?? "");

const labBrowserAsPerson = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "The lab opens every browser context and page through person-browser.ts, which gives it the running browser's own user agent with HeadlessChrome replaced by Chrome.",
    },
    messages: {
      opening:
        "{{name}} opens a browser context or page outside person-browser.ts, so it presents as HeadlessChrome and the product's server serves it the crawler's document. Call openPersonContext or openPersonPage, or open the page from a context they made.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const callee = node.callee;
      if (
        callee.type === "MemberExpression" &&
        callee.property.type === "Identifier" &&
        browserOpenings.has(callee.property.name) &&
        !openedFromContext(callee)
      )
        context.report({
          node: callee,
          messageId: "opening",
          data: { name: memberPath(callee) ?? callee.property.name },
        });
    },
  }),
});

const productBranchFlags = new Set(["isCloud", "isSelfHost", "isLocal"]);

const noProductBranchFlag = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep product branch flags (isCloud, isSelfHost, isLocal) out of shared packages and views.",
    },
    messages: {
      flag: "Shared packages and views must not branch on {{name}}. Pass product-specific slots, callbacks, or components from the host instead.",
    },
  },
  create: (context) => ({
    Identifier(node) {
      if (!productBranchFlags.has(node.name)) return;
      if (node.parent?.type === "Property" && node.parent.shorthand && node.parent.value === node)
        return;
      context.report({ node, messageId: "flag", data: { name: node.name } });
    },
    JSXIdentifier(node) {
      if (productBranchFlags.has(node.name))
        context.report({ node, messageId: "flag", data: { name: node.name } });
    },
  }),
});

const sdkPromiseConstructors = new Set([
  "createExecutor",
  "createRemoteExecutor",
  "createAppRuntime",
]);

const noSdkPromiseImport = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Import Effect-native SDK constructors from @executor-js/sdk/core inside product code instead of the Promise facade.",
    },
    messages: {
      promiseFacade:
        "{{name}} from @executor-js/sdk is the external Promise facade. Internal Effect code must import {{name}} from @executor-js/sdk/core.",
    },
  },
  create: (context) => ({
    ImportDeclaration(node) {
      if (node.importKind === "type" || node.source.value !== "@executor-js/sdk") return;
      for (const specifier of node.specifiers) {
        if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
        const imported =
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : String(specifier.imported.value);
        if (sdkPromiseConstructors.has(imported))
          context.report({ node: specifier, messageId: "promiseFacade", data: { name: imported } });
      }
    },
  }),
});

const fetchLayerConstructors = new Set(["Layer.succeed", "Layer.sync", "Layer.effect"]);
const layerMerges = new Set(["Layer.merge", "Layer.mergeAll"]);

const isFunctionNode = (node: ESTree.Node) =>
  node.type === "ArrowFunctionExpression" ||
  node.type === "FunctionDeclaration" ||
  node.type === "FunctionExpression";

const statementsOf = (node: ESTree.Node) =>
  node.type === "Program" || node.type === "BlockStatement" || node.type === "StaticBlock"
    ? node.body
    : undefined;

const declaredIn = (statement: ESTree.Node) =>
  statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
    ? statement.declaration
    : statement;

const bindingOf = (name: string, from: ESTree.Node) => {
  for (let scope = from.parent; scope !== null; scope = scope.parent) {
    if (
      isFunctionNode(scope) &&
      (scope as ESTree.Function).params.some(
        (param) => param.type === "Identifier" && param.name === name,
      )
    )
      return undefined;
    const body = statementsOf(scope);
    if (body === undefined) continue;
    for (const statement of body) {
      const declaration = declaredIn(statement);
      if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
      for (const declarator of declaration.declarations)
        if (
          declarator.id.type === "Identifier" &&
          declarator.id.name === name &&
          declarator.init !== null &&
          declarator.init !== undefined
        )
          return declarator.init;
    }
  }
  return undefined;
};

const typeWrappers = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);

const unwrapped = (node: ESTree.Node): ESTree.Node => {
  let current = node;
  while (typeWrappers.has(current.type))
    current = (current as ESTree.Node & { readonly expression: ESTree.Node }).expression;
  return current;
};

const resolved = (node: ESTree.Node): ESTree.Node => {
  let current = unwrapped(node);
  for (let step = 0; step < 8 && current.type === "Identifier"; step++) {
    const bound = bindingOf(current.name, current);
    if (bound === undefined) break;
    current = unwrapped(bound);
  }
  return current;
};

const isCustomFetchLayer = (node: ESTree.CallExpression) =>
  fetchLayerConstructors.has(memberPath(node.callee) ?? "") &&
  node.arguments[0] !== undefined &&
  memberPath(unwrapped(node.arguments[0])) === "FetchHttpClient.Fetch";

const carriesCustomFetch = (node: ESTree.Node | null | undefined, depth = 0): boolean => {
  if (node === null || node === undefined || depth > 8) return false;
  const value = resolved(node);
  if (value.type === "ArrayExpression")
    return value.elements.some((element) => carriesCustomFetch(element, depth + 1));
  if (value.type !== "CallExpression") return false;
  if (isCustomFetchLayer(value)) return true;
  if (layerMerges.has(memberPath(value.callee) ?? ""))
    return value.arguments.some((argument) => carriesCustomFetch(argument, depth + 1));
  return value.callee.type === "CallExpression" && carriesCustomFetch(value.callee, depth + 1);
};

const isFreshLayer = (node: ESTree.Node | undefined, depth = 0): boolean => {
  if (node === undefined || depth > 8) return false;
  const value = resolved(node);
  return (
    value.type === "CallExpression" &&
    (memberPath(value.callee) === "Layer.fresh" ||
      (memberPath(value.callee) === "Layer.provide" &&
        value.arguments.length === 1 &&
        isFreshLayer(value.arguments[0], depth + 1)))
  );
};

type DeclaredVariables = (node: ESTree.Node) => ReadonlyArray<{
  readonly name: string;
  readonly references: ReadonlyArray<{ readonly identifier: ESTree.Node; isRead(): boolean }>;
}>;

const withinFreshLayer = (node: ESTree.Node, declared: DeclaredVariables, depth = 0): boolean => {
  let child = node;
  for (let parent = node.parent; parent !== null; child = parent, parent = parent.parent) {
    if (parent.type === "VariableDeclarator" && parent.init === child)
      return depth < 8 && onlyBuiltFresh(parent, declared, depth + 1);
    if (isFunctionNode(parent) || parent.type.endsWith("Statement") || parent.type === "Program")
      return false;
    if (
      parent.type === "CallExpression" &&
      memberPath(parent.callee) === "Layer.fresh" &&
      parent.arguments.includes(child as ESTree.Expression)
    )
      return true;
  }
  return false;
};

const onlyBuiltFresh = (
  declarator: ESTree.VariableDeclarator,
  declared: DeclaredVariables,
  depth: number,
) => {
  const declaration = declarator.parent;
  if (
    declarator.id.type !== "Identifier" ||
    declaration?.type !== "VariableDeclaration" ||
    declaration.kind !== "const" ||
    declaration.parent?.type === "ExportNamedDeclaration"
  )
    return false;
  const name = declarator.id.name;
  const reads = (declared(declarator).find((variable) => variable.name === name)?.references ?? [])
    .filter((reference) => reference.identifier !== declarator.id && reference.isRead())
    .map((reference) => reference.identifier);
  return reads.length > 0 && reads.every((read) => withinFreshLayer(read, declared, depth));
};

const providedInto = (provide: ESTree.CallExpression, provider: ESTree.Node) => {
  if (provide.arguments.length >= 2)
    return provide.arguments[1] === provider ? provide.arguments[0] : undefined;
  const parent = provide.parent;
  if (parent?.type !== "CallExpression") return undefined;
  if (parent.callee === provide) return parent.arguments[0];
  if (
    parent.callee.type === "MemberExpression" &&
    !parent.callee.computed &&
    parent.callee.property.type === "Identifier" &&
    parent.callee.property.name === "pipe"
  ) {
    const step = parent.arguments.indexOf(provide);
    if (step === 0) return parent.callee.object;
    if (step > 0) return parent.arguments[step - 1];
  }
  return undefined;
};

const customFetchBuildsAFreshClient = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "A FetchHttpClient.Fetch given to a layer reaches the fetch client only when that client is built with Layer.fresh.",
    },
    messages: {
      memoized:
        "This fetch reaches only the layers built here, and FetchHttpClient.layer is built once per memo map: in a runtime that already built it, requests ignore this fetch and go through the one it was built with. Provide it into Layer.fresh(FetchHttpClient.layer), or give the client its fetch explicitly per request.",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      if (node.callee.type !== "MemberExpression" || memberPath(node.callee) !== "Layer.provide")
        return;
      const provider = node.arguments.length >= 2 ? node.arguments[1] : node.arguments[0];
      if (provider === undefined || !carriesCustomFetch(provider)) return;
      const declared: DeclaredVariables = (declarator) =>
        context.sourceCode.getDeclaredVariables(declarator);
      if (isFreshLayer(providedInto(node, provider)) || withinFreshLayer(node, declared)) return;
      context.report({ node: provider, messageId: "memoized" });
    },
  }),
});

const noEffectInAuthorApps = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep authored example apps on apps constructors without importing Effect directly.",
    },
    messages: {
      effectImport:
        "Author example apps declare schemas, providers, and tools with apps constructors instead of importing {{source}}.",
    },
  },
  create: (context) => ({
    ImportDeclaration(node) {
      const source = String(node.source.value);
      if (source === "effect" || source.startsWith("effect/") || source.startsWith("@effect/"))
        context.report({ node, messageId: "effectImport", data: { source } });
    },
  }),
});

export default definePlugin({
  meta: { name: "executor" },
  rules: {
    "no-module-level-mutable-state": noModuleLevelMutableState,
    "no-manual-effect-runtime-in-tests": noManualEffectRuntimeInTests,
    "no-shared-wait-in-worker-initialization": noSharedWaitInWorkerInitialization,
    "no-shared-wait-in-module-state": noSharedWaitInModuleState,
    "no-proof-forgery": noProofForgery,
    "account-middleware-through-helper": accountMiddlewareThroughHelper,
    "exportable-schema-pattern": exportableSchemaPattern,
    "authored-code-through-adapter": authoredCodeThroughAdapter,
    "no-secure-context-api": noSecureContextApi,
    "no-url-static-parse": noUrlStaticParse,
    "no-sync-stdio-write": noSyncStdioWrite,
    "no-comments": noComments,
    "no-test-waiting": noTestWaiting,
    "no-test-wall-clock": noTestWallClock,
    "no-test-timeout-or-retry": noTestTimeoutOrRetry,
    "no-skipped-or-focused-tests": noSkippedOrFocusedTests,
    "no-pixel-assertions": noPixelAssertions,
    "journey-through-harness": journeyThroughHarness,
    "loading-counts-as-settling": loadingCountsAsSettling,
    "one-name-per-layer": oneNamePerLayer,
    "harness-requests-on-fresh-connections": harnessRequestsOnFreshConnections,
    "lab-browser-as-person": labBrowserAsPerson,
    "no-file-url-pathname": noFileUrlPathname,
    "no-product-branch-flag": noProductBranchFlag,
    "no-sdk-promise-import": noSdkPromiseImport,
    "no-effect-in-author-apps": noEffectInAuthorApps,
    "custom-fetch-builds-a-fresh-client": customFetchBuildsAFreshClient,
  },
});
