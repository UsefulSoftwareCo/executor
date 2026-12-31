import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-5";

const repository = join(import.meta.dirname, "../../..");
const skipped = new Set(["node_modules", "test", "dist", "native", "mobile"]);
const triggers: Readonly<Record<string, string>> = {
  DialogTrigger: "dialog",
  DropdownMenuTrigger: "dropdown-menu",
  PopoverTrigger: "popover",
  TabsTrigger: "tabs",
};
const roots = new Set(["Dialog", "DropdownMenu", "Popover", "Tabs"]);
const ui = "packages/ui/src/implementation";
const readsTheIdentity = new Set([
  `${ui}/hooks/opener.ts`,
  ...Object.values(triggers).map((component) => `${ui}/components/${component}.tsx`),
]);
const pressed = /^on(Click|DoubleClick|Focus|Key|Mouse|Pointer|Submit|Touch)/;
const actingAttributes = new Set([
  "action",
  "data-product-action",
  "form",
  "formAction",
  "href",
  "to",
]);

const sources = (folder: string): ReadonlyArray<string> =>
  readdirSync(join(repository, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory())
      return skipped.has(entry.name) || entry.name.startsWith(".") ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const isTag = (node: ts.Node): node is Tag =>
  ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node);
const within = (node: ts.Node): ReadonlyArray<ts.Node> => {
  const found: Array<ts.Node> = [node];
  node.forEachChild((child) => {
    found.push(...within(child));
  });
  return found;
};
const above = (node: ts.Node): ReadonlyArray<ts.Node> =>
  node.parent === undefined ? [] : [node.parent, ...above(node.parent)];
const nameOf = (tag: Tag) => tag.tagName.getText();
const whole = (tag: Tag): ts.Node => (ts.isJsxOpeningElement(tag) ? tag.parent : tag);
const attribute = (tag: Tag, name: string) =>
  tag.attributes.properties.find(
    (one): one is ts.JsxAttribute => ts.isJsxAttribute(one) && one.name.getText() === name,
  );
const valueOf = (given: ts.JsxAttribute) =>
  given.initializer !== undefined && ts.isJsxExpression(given.initializer)
    ? given.initializer.expression
    : given.initializer;
const componentAround = (node: ts.Node) => {
  const around = above(node).find(
    (one): one is ts.FunctionDeclaration => ts.isFunctionDeclaration(one) && one.body !== undefined,
  );
  return around;
};
const propIn = (component: ts.FunctionDeclaration | undefined, name: string) =>
  component?.parameters
    .flatMap(({ name: given }) => (ts.isObjectBindingPattern(given) ? given.elements : []))
    .filter((element) => element.name.getText() === name)
    .map((element) => (element.propertyName ?? element.name).getText())[0];
const isSetter = (file: ts.SourceFile, name: string) =>
  within(file).some(
    (node) =>
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.name.elements[1]?.getText() === name &&
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer) &&
      node.initializer.expression.getText() === "useState",
  );

export const readOpeners = () => {
  const files = ["apps", "packages"].flatMap(sources).flatMap((path) => {
    const text = readFileSync(join(repository, path), "utf8");
    if (path.endsWith(".ts") && !text.includes("pressIdentity")) return [];
    return [
      ts.createSourceFile(
        path,
        text,
        ts.ScriptTarget.ES2022,
        true,
        path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      ),
    ];
  });
  const tags = files.flatMap((file) => within(file).filter(isTag));

  const indirect = files
    .filter(({ fileName }) => !readsTheIdentity.has(fileName))
    .flatMap((file) =>
      within(file)
        .filter(
          (node) =>
            (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
            node.text === "pressIdentity" &&
            !ts.isJsxAttribute(node.parent),
        )
        .map((node) => `${file.fileName} ${node.parent.getText()}`),
    );

  const passedAs = (component: ts.FunctionDeclaration | undefined, prop: string) =>
    tags
      .filter((tag) => nameOf(tag) === component?.name?.text)
      .flatMap((tag): ReadonlyArray<ts.Node> => {
        const element = whole(tag);
        if (prop === "children" && ts.isJsxElement(element)) return element.children;
        const given = attribute(tag, prop);
        const value = given === undefined ? undefined : valueOf(given);
        const spread = tag.attributes.properties.filter(ts.isJsxSpreadAttribute);
        return value === undefined ? spread : [value];
      });

  const runs = (handler: ts.Node): ReadonlyArray<string> => {
    if (ts.isIdentifier(handler)) {
      if (isSetter(handler.getSourceFile(), handler.text)) return [];
      const component = componentAround(handler);
      const prop = propIn(component, handler.text);
      return prop === undefined ? [handler.text] : passedAs(component, prop).flatMap(runs);
    }
    if (!ts.isArrowFunction(handler)) return [handler.getText()];
    return within(handler.body).flatMap((node) => {
      if (ts.isCallExpression(node)) return runs(node.expression);
      return ts.isNewExpression(node) ||
        ts.isTaggedTemplateExpression(node) ||
        ts.isDeleteExpression(node) ||
        (ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
        ? [node.getText()]
        : [];
    });
  };

  const handlers = (tag: Tag) =>
    tag.attributes.properties.flatMap((one) => {
      if (ts.isJsxSpreadAttribute(one)) return [one.getText()];
      const name = one.name.getText();
      if (/^on[A-Z]/.test(name)) {
        const value = valueOf(one);
        return value === undefined ? [name] : runs(value);
      }
      if (name === "type") return one.getText() === 'type="button"' ? [] : [one.getText()];
      return actingAttributes.has(name) ? [one.getText()] : [];
    });

  const drawn = (given: ts.Node): ReadonlyArray<string> => {
    if (ts.isParenthesizedExpression(given)) return drawn(given.expression);
    if (ts.isJsxExpression(given))
      return given.expression === undefined ? [] : drawn(given.expression);
    if (ts.isJsxText(given)) return given.text.trim() === "" ? [] : [given.text.trim()];
    if (
      ts.isBinaryExpression(given) &&
      given.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    )
      return [...drawn(given.left), ...drawn(given.right)];
    if (ts.isIdentifier(given)) {
      const component = componentAround(given);
      const prop = propIn(component, given.text);
      return prop === undefined ? [given.text] : passedAs(component, prop).flatMap(drawn);
    }
    const tag = ts.isJsxElement(given) ? given.openingElement : given;
    if (!isTag(tag)) return [given.getText()];
    return ["button", "Button"].includes(nameOf(tag)) ? [] : [`<${nameOf(tag)}>`];
  };

  const drawnByCaller = (given: ts.Node): ReadonlyArray<string> =>
    within(given).flatMap((node) => {
      const component = componentAround(node);
      const prop = ts.isIdentifier(node) ? propIn(component, node.text) : undefined;
      if (prop === undefined) return [];
      return passedAs(component, prop).flatMap((value) => [
        ...within(value).filter(isTag).flatMap(handlers),
        ...drawnByCaller(value),
      ]);
    });

  const isFrom = (tag: Tag, component: string) =>
    tag
      .getSourceFile()
      .statements.some(
        (statement) =>
          ts.isImportDeclaration(statement) &&
          statement.importClause?.getText().includes(nameOf(tag)) === true &&
          new RegExp(`/components/${component}(\\.tsx)?["']$`).test(
            statement.moduleSpecifier.getText(),
          ),
      );

  const openers = tags.flatMap((tag) => {
    const identity = attribute(tag, "pressIdentity");
    if (identity === undefined) return [];
    const component = triggers[nameOf(tag)];
    const element = whole(tag);
    const children = ts.isJsxElement(element) ? element.children : [];
    const root = above(element).find(
      (one): one is ts.JsxElement => ts.isJsxElement(one) && roots.has(nameOf(one.openingElement)),
    );
    const replaced = attribute(tag, "asChild") !== undefined;
    const around = above(element)
      .filter((one) => ts.isJsxElement(one))
      .flatMap((one) => one.openingElement.attributes.properties)
      .filter((one) => ts.isJsxSpreadAttribute(one) || pressed.test(one.name.getText()));
    return [
      {
        opener: `${tag.getSourceFile().fileName} ${identity.getText()}`,
        does: [
          ...(component === undefined || !isFrom(tag, component) ? [`<${nameOf(tag)}>`] : []),
          ...(root === undefined ? ["no menu, dialog, panel or tabs around it"] : []),
          ...(root === undefined ? [] : handlers(root.openingElement)),
          ...within(element).filter(isTag).flatMap(handlers),
          ...(replaced ? children.flatMap(drawn) : []),
          ...children.flatMap(drawnByCaller),
          ...around.map((one) => one.getText()),
        ],
      },
    ];
  });

  const marked = tags.flatMap((tag) => {
    const marks = tag.attributes.properties.filter((one) =>
      /\buseOpener\b|\bdata-opens\b/.test(
        ts.isJsxSpreadAttribute(one) ? one.getText() : one.name.getText(),
      ),
    );
    return marks.length === 0
      ? []
      : [
          {
            file: tag.getSourceFile().fileName,
            tag: nameOf(tag),
            does: tag.attributes.properties
              .map((one) => (ts.isJsxAttribute(one) ? one.name.getText() : one.getText()))
              .filter((one) => /^on[A-Z]/.test(one)),
          },
        ];
  });
  return { openers, marked, indirect };
};
