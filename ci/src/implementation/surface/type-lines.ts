import { relative } from "node:path";
import ts from "typescript-5";

type Reference = { readonly symbol: ts.Symbol; readonly mode: "type" | "typeof" };
const longUnion = 160;
const sharedShapeLines = 6;

const leafFlags =
  ts.TypeFlags.Any |
  ts.TypeFlags.Unknown |
  ts.TypeFlags.String |
  ts.TypeFlags.Number |
  ts.TypeFlags.Boolean |
  ts.TypeFlags.BigInt |
  ts.TypeFlags.ESSymbol |
  ts.TypeFlags.Void |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Null |
  ts.TypeFlags.Never |
  ts.TypeFlags.NonPrimitive |
  ts.TypeFlags.Literal |
  ts.TypeFlags.UniqueESSymbol |
  ts.TypeFlags.TypeParameter |
  ts.TypeFlags.Index |
  ts.TypeFlags.IndexedAccess |
  ts.TypeFlags.Conditional |
  ts.TypeFlags.Substitution |
  ts.TypeFlags.TemplateLiteral |
  ts.TypeFlags.StringMapping;

const printFlags =
  ts.TypeFormatFlags.NoTruncation |
  ts.TypeFormatFlags.WriteArrowStyleSignature |
  ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

const oneLine = (text: string) => text.replace(/\s*\n\s*/gu, " ");
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const objectFlags = (type: ts.Type) =>
  type.flags & ts.TypeFlags.Object ? (type as ts.ObjectType).objectFlags : 0;

export const makeTypeLines = (program: ts.Program, root: string) => {
  const checker = program.getTypeChecker();
  const isLibraryFile = (file: ts.SourceFile) =>
    program.isSourceFileDefaultLibrary(file) || file.fileName.includes("/node_modules/");
  const isOwn = (symbol: ts.Symbol) =>
    (symbol.declarations ?? []).some((declaration) => !isLibraryFile(declaration.getSourceFile()));

  const symbolIds = new Map<ts.Symbol, number>();
  const references: Array<Reference> = [];
  const referenceIds = new Map<string, number>();
  const exportedNames = new Map<ts.Symbol, string>();
  const typeNames = new Map<ts.Type, Reference>();
  const internal = new Set<ts.Symbol>();
  const emitted = new Set<ts.Symbol>();
  const owners = new Map<ts.Symbol, ts.Symbol>();

  const token = (symbol: ts.Symbol, mode: Reference["mode"]) => {
    const id = symbolIds.get(symbol) ?? symbolIds.size;
    symbolIds.set(symbol, id);
    const key = `${id}:${mode}`;
    const existing = referenceIds.get(key);
    if (existing !== undefined) return `\uE000${existing}\uE001`;
    references.push({ symbol, mode });
    referenceIds.set(key, references.length - 1);
    return `\uE000${references.length - 1}\uE001`;
  };

  const refer = (symbol: ts.Symbol, mode: Reference["mode"]) => {
    if (owners.has(symbol) || (!exportedNames.has(symbol) && isOwn(symbol))) internal.add(symbol);
    return token(symbol, mode);
  };

  const hasAnonymousContent = (type: ts.Type, depth: number): boolean => {
    if (depth > 8) return false;
    if (type.isUnionOrIntersection())
      return type.types.some((member) => hasAnonymousContent(member, depth + 1));
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const flags = objectFlags(type);
    if (flags & ts.ObjectFlags.Reference)
      return checker
        .getTypeArguments(type as ts.TypeReference)
        .some((argument) => hasAnonymousContent(argument, depth + 1));
    if (flags & (ts.ObjectFlags.Anonymous | ts.ObjectFlags.Mapped | ts.ObjectFlags.ReverseMapped))
      return (
        type.getProperties().length > 0 ||
        checker.getIndexInfosOfType(type).length > 0 ||
        type.getConstructSignatures().length > 0
      );
    return false;
  };

  const register = (name: string, symbol: ts.Symbol) => {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const current = exportedNames.get(target);
    if (current !== undefined && (current === target.name || current <= name)) return target;
    exportedNames.set(target, name);
    if (target.flags & ts.SymbolFlags.Value && !(target.flags & ts.SymbolFlags.Class)) {
      const type = checker.getTypeOfSymbol(target);
      if (type.getCallSignatures().length === 0 && hasAnonymousContent(type, 0))
        typeNames.set(type, { symbol: target, mode: "typeof" });
    }
    if (target.flags & ts.SymbolFlags.TypeAlias) {
      const type = checker.getDeclaredTypeOfSymbol(target);
      if (type.aliasSymbol !== target && hasAnonymousContent(type, 0))
        typeNames.set(type, { symbol: target, mode: "type" });
    }
    return target;
  };

  const registerOwnConstants = () => {
    const isFunctionValue = (type: ts.Type) =>
      type.getCallSignatures().length > 0 && type.getProperties().length === 0;
    for (const file of program.getSourceFiles()) {
      if (isLibraryFile(file)) continue;
      for (const statement of file.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const symbol = checker.getSymbolAtLocation(declaration.name);
          if (symbol === undefined) continue;
          const type = checker.getTypeOfSymbol(symbol);
          if (isFunctionValue(type) || !hasAnonymousContent(type, 0)) continue;
          if (!typeNames.has(type)) typeNames.set(type, { symbol, mode: "typeof" });
          if (!isAnonymousObject(type)) continue;
          for (const property of type.getProperties()) {
            const propertyType = checker.getTypeOfSymbol(property);
            if (isFunctionValue(propertyType) || !hasAnonymousContent(propertyType, 0)) continue;
            if (typeNames.has(propertyType)) continue;
            owners.set(property, symbol);
            typeNames.set(propertyType, { symbol: property, mode: "typeof" });
          }
        }
      }
    }
  };

  type Line = { readonly path: string; readonly lines: Array<string>; counter: number };

  const isFunctionOnly = (type: ts.Type) =>
    type.getCallSignatures().length > 0 &&
    type.getProperties().length === 0 &&
    type.getConstructSignatures().length === 0 &&
    checker.getIndexInfosOfType(type).length === 0;

  const isAnonymousObject = (type: ts.Type, ignoreAlias = false) => {
    if (!(type.flags & ts.TypeFlags.Object) || (!ignoreAlias && type.aliasSymbol !== undefined))
      return false;
    const flags = objectFlags(type);
    if (flags & ts.ObjectFlags.Reference) return false;
    if (
      !(flags & (ts.ObjectFlags.Anonymous | ts.ObjectFlags.Mapped | ts.ObjectFlags.ReverseMapped))
    )
      return false;
    const symbol = type.getSymbol();
    if (
      symbol !== undefined &&
      symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Enum | ts.SymbolFlags.ValueModule)
    )
      return false;
    return !isFunctionOnly(type);
  };

  const typeArguments = (reference: ts.TypeReference) => {
    const all = checker.getTypeArguments(reference);
    const declared = reference.target.typeParameters?.length ?? all.length;
    return all.slice(0, declared);
  };

  const withArguments = (name: string, args: ReadonlyArray<ts.Type>, at: Line, stack: Stack) =>
    args.length === 0 ? name : `${name}<${args.map((arg) => summary(arg, at, stack)).join(", ")}>`;

  type Stack = ReadonlySet<ts.Type>;

  const signatureText = (signature: ts.Signature, at: Line, stack: Stack): string => {
    const typeParameters = (signature.getTypeParameters() ?? []).map((parameter) => {
      const constraint = parameter.getConstraint();
      const fallback = parameter.getDefault();
      return `${parameter.symbol.name}${constraint === undefined ? "" : ` extends ${summary(constraint, at, stack)}`}${fallback === undefined ? "" : ` = ${summary(fallback, at, stack)}`}`;
    });
    const parameters = signature.getParameters().map((parameter) => {
      const declaration = parameter.valueDeclaration;
      const rest =
        declaration !== undefined && ts.isParameter(declaration) && declaration.dotDotDotToken
          ? "..."
          : "";
      const optional =
        declaration !== undefined &&
        ts.isParameter(declaration) &&
        checker.isOptionalParameter(declaration)
          ? "?"
          : "";
      return `${rest}${parameter.name}${optional}: ${summary(checker.getTypeOfSymbol(parameter), at, stack)}`;
    });
    const predicate = checker.getTypePredicateOfSignature(signature);
    const returns =
      predicate !== undefined && predicate.type !== undefined
        ? `${predicate.kind === ts.TypePredicateKind.AssertsIdentifier || predicate.kind === ts.TypePredicateKind.AssertsThis ? "asserts " : ""}${predicate.parameterName ?? "this"} is ${summary(predicate.type, at, stack)}`
        : summary(signature.getReturnType(), at, stack);
    return `${typeParameters.length === 0 ? "" : `<${typeParameters.join(", ")}>`}(${parameters.join(", ")}) => ${returns}`;
  };

  const isBoolean = (member: ts.Type, value: string) =>
    (member.flags & ts.TypeFlags.BooleanLiteral) !== 0 && checker.typeToString(member) === value;

  const literalText = (type: ts.Type): string | undefined => {
    if (type.isLiteral() || type.flags & ts.TypeFlags.BooleanLiteral)
      return checker.typeToString(type);
    if (objectFlags(type) & ts.ObjectFlags.Reference) {
      const args = typeArguments(type as ts.TypeReference);
      if (args.length === 1 && args[0] !== undefined) return literalText(args[0]);
    }
    if (type.aliasSymbol !== undefined && type.aliasTypeArguments?.length === 1) {
      const [only] = type.aliasTypeArguments;
      return only === undefined ? undefined : literalText(only);
    }
    return undefined;
  };

  const discriminants = (members: ReadonlyArray<ts.Type>) => {
    const firstArgument = members.map((member) => {
      const args =
        objectFlags(member) & ts.ObjectFlags.Reference
          ? typeArguments(member as ts.TypeReference)
          : (member.aliasTypeArguments ?? []);
      const first = args[0];
      return first === undefined ? undefined : literalText(first);
    });
    if (
      firstArgument.every((text) => text !== undefined) &&
      new Set(firstArgument).size === members.length
    )
      return firstArgument;
    const fieldsOf = (member: ts.Type) => {
      if (objectFlags(member) & ts.ObjectFlags.Reference) {
        const args = typeArguments(member as ts.TypeReference);
        const object = args.find((arg) => isAnonymousObject(arg, true));
        if (object !== undefined) return object;
      }
      return member;
    };
    const names = [
      ...new Set(
        members.flatMap((member) =>
          fieldsOf(member)
            .getProperties()
            .map((p) => p.name),
        ),
      ),
    ].sort((a, b) => (a === "_tag" ? -1 : b === "_tag" ? 1 : byText(a, b)));
    for (const name of names) {
      const values = members.map((member) => {
        const property = fieldsOf(member).getProperty(name);
        const value =
          property === undefined ? undefined : literalText(checker.getTypeOfSymbol(property));
        return value === undefined ? undefined : `${name}=${value}`;
      });
      if (values.every((text) => text !== undefined) && new Set(values).size === members.length)
        return values;
    }
    return undefined;
  };

  const blocks = new Map<
    number,
    { readonly path: string; readonly lines: ReadonlyArray<string> }
  >();
  const counters = { block: 0 };
  const block = (path: string, lines: ReadonlyArray<string>) => {
    counters.block += 1;
    blocks.set(counters.block, { path, lines });
    return `\uE002${counters.block}\uE002`;
  };
  const blockId = (line: string) =>
    line.startsWith("\uE002") ? Number(line.slice(1, -1)) : undefined;
  const expand = (lines: ReadonlyArray<string>): Array<string> =>
    lines.flatMap((line) => {
      const id = blockId(line);
      if (id === undefined) return [line];
      const found = blocks.get(id);
      return found === undefined ? [] : expand(found.lines);
    });
  const discard = (from: number) => {
    for (const id of blocks.keys()) if (id > from) blocks.delete(id);
  };

  const stable = (text: string) =>
    text.replace(/\uE000(\d+)\uE001/gu, (_match, id: string) => {
      const reference = references[Number(id)];
      return reference === undefined
        ? ""
        : `${reference.mode === "typeof" ? "typeof " : ""}${reference.symbol.name} ${sourceOf(reference.symbol)}`;
    });

  const scratchRender = (member: ts.Type, path: string, stack: Stack) => {
    const start = counters.block;
    const scratch: Line = { path, lines: [], counter: 0 };
    const text = summary(member, scratch, stack);
    const key = stable(`${text}\n${expand(scratch.lines).sort(byText).join("\n")}`);
    discard(start);
    return { member, text, key, placeholders: scratch.counter };
  };

  const unionText = (type: ts.UnionType, at: Line, stack: Stack) => {
    const boolean =
      type.types.some((member) => isBoolean(member, "true")) &&
      type.types.some((member) => isBoolean(member, "false"));
    const kept = type.types.filter(
      (member) => !(boolean && member.flags & ts.TypeFlags.BooleanLiteral),
    );
    const rendered = kept
      .map((member) => scratchRender(member, at.path, stack))
      .sort((a, b) => byText(a.key, b.key));
    const joined = [...rendered.map((entry) => entry.text), ...(boolean ? ["boolean"] : [])];
    const withPlaceholders = rendered.filter((entry) => entry.placeholders > 0).length;
    if (joined.join(" | ").length <= longUnion && withPlaceholders < 2) {
      const parts = rendered.map(({ member }) => summary(member, at, stack));
      if (boolean) parts.push("boolean");
      return parts.join(" | ");
    }
    at.counter += 1;
    const base = `${at.path}{${at.counter}}`;
    const labels = discriminants(rendered.map((entry) => entry.member));
    const numbered = rendered.filter((entry) => entry.placeholders > 0);
    const out: Array<string> = [];
    rendered.forEach((entry, index) => {
      const label =
        labels?.[index] ??
        (entry.placeholders === 0 ? undefined : `${numbered.indexOf(entry) + 1}`);
      const path = label === undefined ? base : `${base}|${label}`;
      const own: Line = { path, lines: [], counter: 0 };
      const text = summary(entry.member, own, stack);
      out.push(label === undefined ? `${base} | ${text}` : `${path}: ${text}`, ...own.lines);
    });
    if (boolean) out.push(`${base} | boolean`);
    at.lines.push(...out);
    return `{${at.counter}}`;
  };

  const summary = (type: ts.Type, at: Line, stack: Stack, top = false): string =>
    summaryOf(type, at, stack, top);
  const summaryOf = (type: ts.Type, at: Line, stack: Stack, top: boolean): string => {
    const named = top ? undefined : typeNames.get(type);
    if (named !== undefined) return refer(named.symbol, named.mode);
    const alias = type.aliasSymbol;
    if (!top && alias !== undefined && alias.flags & ts.SymbolFlags.TypeAlias)
      return withArguments(refer(alias, "type"), type.aliasTypeArguments ?? [], at, stack);
    if (type.flags & ts.TypeFlags.EnumLiteral && type.flags & ts.TypeFlags.Union) {
      const symbol = type.getSymbol();
      if (symbol !== undefined) return refer(symbol, "type");
    }
    if (type.isUnion())
      return stack.has(type) ? "(recursive)" : unionText(type, at, new Set(stack).add(type));
    if (type.isIntersection())
      return type.types.map((member) => summary(member, at, stack)).join(" & ");
    if (type.flags & leafFlags || !(type.flags & ts.TypeFlags.Object))
      return oneLine(checker.typeToString(type, undefined, printFlags));
    const flags = objectFlags(type);
    if (flags & ts.ObjectFlags.Reference) {
      const reference = type as ts.TypeReference;
      const target = reference.target;
      if (objectFlags(target) & ts.ObjectFlags.Tuple) {
        const tuple = target as ts.TupleType;
        const elements = checker.getTypeArguments(reference).map((element, index) => {
          const flag = tuple.elementFlags[index] ?? ts.ElementFlags.Required;
          const text = summary(element, at, stack);
          return flag & ts.ElementFlags.Variadic
            ? `...${text}`
            : flag & ts.ElementFlags.Rest
              ? `...${text}[]`
              : flag & ts.ElementFlags.Optional
                ? `${text}?`
                : text;
        });
        return `${tuple.readonly ? "readonly " : ""}[${elements.join(", ")}]`;
      }
      const symbol = target.getSymbol();
      if (symbol !== undefined && target !== type)
        return withArguments(refer(symbol, "type"), typeArguments(reference), at, stack);
      if (symbol !== undefined) return refer(symbol, "type");
    }
    const symbol = type.getSymbol();
    if (symbol !== undefined && symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class)) {
      if (flags & (ts.ObjectFlags.Class | ts.ObjectFlags.Interface)) return refer(symbol, "type");
    }
    if (
      symbol !== undefined &&
      symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Enum | ts.SymbolFlags.ValueModule) &&
      flags & ts.ObjectFlags.Anonymous
    )
      return refer(symbol, "typeof");
    if (stack.has(type) || recursion(type, stack)) return "(recursive)";
    const inner = new Set(stack).add(type);
    if (isFunctionOnly(type)) {
      const signatures = type
        .getCallSignatures()
        .map((signature) => signatureText(signature, at, inner));
      return signatures.length === 1
        ? (signatures[0] ?? "")
        : signatures.map((text) => `(${text})`).join(" & ");
    }
    if (
      type.getProperties().length === 0 &&
      checker.getIndexInfosOfType(type).length === 0 &&
      type.getConstructSignatures().length === 0 &&
      type.getCallSignatures().length === 0
    )
      return "{}";
    at.counter += 1;
    const placeholder = `{${at.counter}}`;
    const members: Array<string> = [];
    memberLines(`${at.path}${placeholder}`, type, members, inner, () => true);
    at.lines.push(block(`${at.path}${placeholder}`, members));
    return placeholder;
  };

  const origin = (type: ts.Type) => type.getSymbol()?.declarations?.[0] ?? type;
  const recursion = (type: ts.Type, stack: Stack) => {
    const own = origin(type);
    let repeats = 0;
    for (const entry of stack) if (origin(entry) === own) repeats += 1;
    return repeats > 3;
  };

  const propertyName = (property: ts.Symbol) => {
    const escaped = String(property.escapedName);
    return escaped.startsWith("__@") ? checker.symbolToString(property) : property.name;
  };

  const valueLines = (
    path: string,
    type: ts.Type,
    lines: Array<string>,
    stack: Stack,
    top = false,
  ) => {
    if (isAnonymousObject(type, top) && !stack.has(type) && (top || !typeNames.has(type))) {
      lines.push(`${path}: object`);
      const members: Array<string> = [];
      memberLines(path, type, members, new Set(stack).add(type), () => true);
      lines.push(block(path, members));
      return;
    }
    const at: Line = { path, lines, counter: 0 };
    lines.push(`${path}: ${summary(type, at, stack, top)}`);
  };

  const signatureLines = (
    path: string,
    label: string,
    signatures: ReadonlyArray<ts.Signature>,
    lines: Array<string>,
    stack: Stack,
  ) => {
    for (const signature of signatures) {
      const at: Line = { path, lines, counter: 0 };
      lines.push(`${path}${label}: ${signatureText(signature, at, stack)}`);
    }
  };

  const memberLines = (
    path: string,
    type: ts.Type,
    lines: Array<string>,
    stack: Stack,
    include: (property: ts.Symbol) => boolean,
  ) => {
    for (const property of type.getProperties()) {
      if (!include(property)) continue;
      const optional = property.flags & ts.SymbolFlags.Optional ? "?" : "";
      const name = `${path}.${propertyName(property)}${optional}`;
      const propertyType = checker.getTypeOfSymbol(property);
      if (
        isFunctionOnly(propertyType) &&
        !typeNames.has(propertyType) &&
        propertyType.aliasSymbol === undefined
      )
        signatureLines(name, "", propertyType.getCallSignatures(), lines, stack);
      else valueLines(name, propertyType, lines, stack);
    }
    for (const info of checker.getIndexInfosOfType(type)) {
      const at: Line = {
        path: `${path}[${checker.typeToString(info.keyType)}]`,
        lines,
        counter: 0,
      };
      lines.push(`${at.path}: ${summary(info.type, at, stack)}`);
    }
    if (type.getProperties().length > 0 || checker.getIndexInfosOfType(type).length > 0) {
      signatureLines(path, "()", type.getCallSignatures(), lines, stack);
      signatureLines(path, " new", type.getConstructSignatures(), lines, stack);
    }
  };

  const within = (owners: ReadonlyArray<ts.Node>) => (node: ts.Node) =>
    owners.some(
      (owner) =>
        owner.getSourceFile() === node.getSourceFile() &&
        owner.pos <= node.pos &&
        node.end <= owner.end,
    );
  const declaredIn = (owners: ReadonlyArray<ts.Node>) => (property: ts.Symbol) =>
    (property.declarations ?? []).some(within(owners));

  const typeParameterText = (symbol: ts.Symbol, key: string, lines: Array<string>) => {
    const declared = checker.getDeclaredTypeOfSymbol(symbol);
    const parameters =
      symbol.flags & ts.SymbolFlags.TypeAlias
        ? aliasParameters(symbol)
        : ((declared as ts.InterfaceType).localTypeParameters ?? []);
    if (parameters.length === 0) return;
    const at: Line = { path: `${key} type parameters`, lines, counter: 0 };
    const text = parameters
      .map((parameter) => {
        const constraint = parameter.getConstraint();
        const fallback = parameter.getDefault();
        return `${parameter.symbol.name}${constraint === undefined ? "" : ` extends ${summary(constraint, at, new Set())}`}${fallback === undefined ? "" : ` = ${summary(fallback, at, new Set())}`}`;
      })
      .join(", ");
    lines.push(`${at.path}: <${text}>`);
  };

  const aliasParameters = (symbol: ts.Symbol): ReadonlyArray<ts.TypeParameter> =>
    (symbol.declarations ?? [])
      .filter(ts.isTypeAliasDeclaration)
      .flatMap((declaration) => declaration.typeParameters ?? [])
      .map((parameter) => checker.getTypeAtLocation(parameter) as ts.TypeParameter);

  const kinds = (symbol: ts.Symbol) => {
    const f = symbol.flags;
    const out: Array<string> = [];
    if (f & ts.SymbolFlags.Class) out.push("class");
    else if (f & ts.SymbolFlags.Function) out.push("function");
    else if (f & ts.SymbolFlags.Variable) out.push("const");
    if (f & ts.SymbolFlags.Interface) out.push("interface");
    if (f & ts.SymbolFlags.TypeAlias) out.push("type");
    if (f & ts.SymbolFlags.Enum) out.push("enum");
    if (f & ts.SymbolFlags.Module) out.push("namespace");
    return out.length === 0 ? "export" : out.join(", ");
  };

  const symbolLines = (key: string, target: ts.Symbol) => {
    const lines: Array<string> = [`${key}  ${kinds(target)}`];
    const none: Stack = new Set();
    if (target.flags & ts.SymbolFlags.Class) {
      const instance = checker.getDeclaredTypeOfSymbol(target);
      const statics = checker.getTypeOfSymbol(target);
      const declarations = target.declarations ?? [];
      typeParameterText(target, key, lines);
      for (const base of checker.getBaseTypes(instance as ts.InterfaceType))
        valueLines(`${key}  extends`, base, lines, none);
      memberLines(key, instance, lines, none, declaredIn(declarations));
      memberLines(
        `${key}  static`,
        statics,
        lines,
        none,
        (property) => property.name !== "prototype" && declaredIn(declarations)(property),
      );
      const constructors = statics
        .getConstructSignatures()
        .filter(
          (signature) =>
            signature.declaration !== undefined && within(declarations)(signature.declaration),
        );
      signatureLines(key, "  new", constructors, lines, none);
      return lines;
    }
    if (target.flags & ts.SymbolFlags.Enum) {
      for (const member of checker.getExportsOfModule(target)) {
        const value = member.valueDeclaration;
        const constant =
          value !== undefined && ts.isEnumMember(value)
            ? checker.getConstantValue(value)
            : undefined;
        lines.push(`${key}.${member.name} = ${JSON.stringify(constant ?? null)}`);
      }
      return lines;
    }
    if (target.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable)) {
      const type = checker.getTypeOfSymbol(target);
      if (isFunctionOnly(type))
        signatureLines(key, "  signature", type.getCallSignatures(), lines, none);
      else valueLines(`${key}  value`, type, lines, none, true);
    }
    if (target.flags & ts.SymbolFlags.Interface) {
      const type = checker.getDeclaredTypeOfSymbol(target);
      const declarations = (target.declarations ?? []).filter(ts.isInterfaceDeclaration);
      typeParameterText(target, key, lines);
      for (const base of checker.getBaseTypes(type as ts.InterfaceType))
        valueLines(`${key}  extends`, base, lines, none);
      memberLines(key, type, lines, none, declaredIn(declarations));
    }
    if (target.flags & ts.SymbolFlags.TypeAlias) {
      const type = checker.getDeclaredTypeOfSymbol(target);
      typeParameterText(target, key, lines);
      const schemaType =
        target.flags & ts.SymbolFlags.Value
          ? checker.getTypeOfSymbol(target).getProperty("Type")
          : undefined;
      if (schemaType !== undefined && checker.getTypeOfSymbol(schemaType) === type)
        lines.push(`${key}  type: (typeof ${target.name})["Type"]`);
      else if (isAnonymousObject(type, true))
        memberLines(key, type, lines, new Set([type]), () => true);
      else {
        const at: Line = { path: `${key}  type`, lines, counter: 0 };
        lines.push(`${key}  type: ${summary(type, at, none, true)}`);
      }
    }
    return lines;
  };

  const sourceOf = (symbol: ts.Symbol) => {
    const declaration = symbol.declarations?.[0];
    return declaration === undefined ? "" : relative(root, declaration.getSourceFile().fileName);
  };

  const entryLines = (entryName: string, file: string) => {
    const source = program.getSourceFile(file);
    if (source === undefined) throw new Error(`${file} is not in the program`);
    const moduleSymbol = checker.getSymbolAtLocation(source);
    if (moduleSymbol === undefined) throw new Error(`${file} has no module symbol`);
    return checker.getExportsOfModule(moduleSymbol).map((symbol) => ({
      name: symbol.name,
      target: register(symbol.name, symbol),
      entry: entryName,
    }));
  };

  const render = (
    groups: ReadonlyArray<{
      readonly prefix: string;
      readonly symbols: ReadonlyArray<{
        readonly name: string;
        readonly target?: ts.Symbol;
        readonly type?: ts.Type;
      }>;
    }>,
    internalPrefix: string,
    internalNote = ", not exported",
  ) => {
    registerOwnConstants();
    const raw: Array<string> = [];
    const seen = new Map<ts.Symbol, string>();
    for (const group of groups)
      for (const entry of group.symbols) {
        const { name } = entry;
        const key = `${group.prefix}  ${name}`;
        if (entry.target === undefined) {
          if (entry.type !== undefined)
            valueLines(`${key}  value`, entry.type, raw, new Set(), true);
          continue;
        }
        const target = entry.target;
        const first = seen.get(target);
        if (first !== undefined) {
          raw.push(`${key}  ${kinds(target)}: same as ${first}`);
          continue;
        }
        seen.set(target, key);
        emitted.add(target);
        if (exportedNames.get(target) !== name) {
          raw.push(`${key}  ${kinds(target)}: same as ${token(target, "type")}`);
          continue;
        }
        raw.push(...symbolLines(key, target));
      }
    const pendingInternal = () => [...internal].filter((symbol) => !emitted.has(symbol));
    for (let next = pendingInternal(); next.length > 0; next = pendingInternal())
      for (const symbol of next) {
        emitted.add(symbol);
        const key = `${internalPrefix}  ${token(symbol, "type")}`;
        const owner = owners.get(symbol);
        raw.push(
          `${key}  declared in ${sourceOf(owner ?? symbol)}${owner !== undefined && exportedNames.has(owner) ? "" : internalNote}`,
        );
        if (owner === undefined) raw.push(...symbolLines(key, symbol).slice(1));
        else valueLines(`${key}  value`, checker.getTypeOfSymbol(symbol), raw, new Set(), true);
      }
    const names = displayNames();
    for (const [property, owner] of owners)
      names.set(property, `${names.get(owner) ?? owner.name}.${property.name}`);
    const named = (line: string) =>
      line.replace(/\uE000(\d+)\uE001/gu, (_match, id: string) => {
        const reference = references[Number(id)];
        if (reference === undefined) throw new Error(`Unknown reference ${id}`);
        const name = names.get(reference.symbol) ?? reference.symbol.name;
        return reference.mode === "typeof" ? `typeof ${name}` : name;
      });
    return shareShapes(raw.map(named), named);
  };

  const shareShapes = (raw: ReadonlyArray<string>, named: (line: string) => string) => {
    const live = new Map(
      [...blocks].map(([id, found]) => [
        id,
        {
          path: named(found.path),
          lines: found.lines.map((line) => (blockId(line) === undefined ? named(line) : line)),
        },
      ]),
    );
    const parent = new Map<number, number | undefined>();
    for (const line of raw) {
      const id = blockId(line);
      if (id !== undefined) parent.set(id, undefined);
    }
    for (const [id, found] of live)
      for (const line of found.lines) {
        const child = blockId(line);
        if (child !== undefined) parent.set(child, id);
      }
    const full = new Map<number, ReadonlyArray<string>>();
    const fullLines = (id: number): ReadonlyArray<string> => {
      const cached = full.get(id);
      if (cached !== undefined) return cached;
      const found = live.get(id);
      const lines =
        found === undefined
          ? []
          : found.lines.flatMap((line) => {
              const child = blockId(line);
              return child === undefined ? [line] : fullLines(child);
            });
      full.set(id, lines);
      return lines;
    };
    const keyOf = (id: number) => {
      const found = live.get(id);
      if (found === undefined) return "";
      return fullLines(id)
        .map((line) =>
          line.startsWith(found.path) ? `\uE003${line.slice(found.path.length)}` : line,
        )
        .sort(byText)
        .join("\n");
    };
    const keys = new Map([...parent.keys()].map((id) => [id, keyOf(id)]));
    const canonical = new Map<number, string>();
    const decided = new Set<string>();
    const visible = (id: number): boolean => {
      const up = parent.get(id);
      return up === undefined ? true : visible(up) && !canonical.has(up);
    };
    const bySize = [...new Set(keys.values())]
      .map((key) => ({ key, size: key.split("\n").length }))
      .filter(({ size }) => size >= sharedShapeLines)
      .sort((a, b) => b.size - a.size || byText(a.key, b.key));
    for (const { key } of bySize) {
      if (decided.has(key)) continue;
      decided.add(key);
      const occurrences = [...keys]
        .filter(([id, own]) => own === key && visible(id))
        .map(([id]) => ({ id, path: live.get(id)?.path ?? "" }))
        .sort((a, b) => byText(a.path, b.path));
      const [first, ...rest] = occurrences;
      if (first === undefined) continue;
      for (const other of rest) canonical.set(other.id, first.path);
    }
    const out = (lines: ReadonlyArray<string>): Array<string> =>
      lines.flatMap((line) => {
        const id = blockId(line);
        if (id === undefined) return [line];
        const found = live.get(id);
        if (found === undefined) return [];
        const same = canonical.get(id);
        if (same === undefined) return out(found.lines);
        const entry = found.path.slice(0, found.path.indexOf("  ") + 2);
        return [
          `${found.path}: same shape as ${entry.length > 2 && same.startsWith(entry) ? same.slice(entry.length) : same}`,
        ];
      });
    return out(raw);
  };

  const displayNames = () => {
    const named = new Map<ts.Symbol, string>();
    const byName = new Map<string, Set<ts.Symbol>>();
    const note = (name: string, symbol: ts.Symbol) => {
      const set = byName.get(name) ?? new Set();
      set.add(symbol);
      byName.set(name, set);
    };
    for (const [symbol, name] of exportedNames) note(name, symbol);
    for (const symbol of internal)
      if (!exportedNames.has(symbol) && !owners.has(symbol)) note(symbol.name, symbol);
    for (const owner of owners.values())
      if (!exportedNames.has(owner) && !internal.has(owner)) note(owner.name, owner);
    for (const reference of references)
      if (
        !exportedNames.has(reference.symbol) &&
        !internal.has(reference.symbol) &&
        !owners.has(reference.symbol)
      )
        note(reference.symbol.name, reference.symbol);
    for (const [name, symbols] of byName) {
      const own = [...symbols].filter(
        (symbol) => exportedNames.has(symbol) || internal.has(symbol),
      );
      for (const symbol of symbols) {
        const exported = exportedNames.get(symbol);
        if (exported !== undefined) named.set(symbol, exported);
        else if (own.length > 1 && internal.has(symbol))
          named.set(symbol, `${name}@${sourceOf(symbol)}`);
        else named.set(symbol, name);
      }
    }
    return named;
  };

  return { checker, entryLines, register, render, typeNames, isOwn };
};
