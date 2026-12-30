import { Result } from "effect";
import { SaxesParser } from "saxes";
import { appUiIcon } from "apps/ui/contracts";

const svgNamespace = "http://www.w3.org/2000/svg";
const shapeRequired = `${appUiIcon.source} must contain one <svg xmlns="${svgNamespace}"> element.`;

export const uiIconProblem = (content: string): string | undefined => {
  let doctype = /<!(?:DOCTYPE|ENTITY)/iu.test(content);
  let malformed: string | undefined;
  let root: boolean | undefined;
  let instruction: string | undefined;
  let element: string | undefined;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", (error) => {
    malformed ??= (error.message.split("\n")[0] ?? error.message).replace(/\.$/u, "");
  });
  parser.on("doctype", () => {
    doctype = true;
  });
  parser.on("processinginstruction", (found) => {
    instruction ??= found.target;
  });
  parser.on("opentag", (tag) => {
    if (root === undefined)
      root =
        tag.local === "svg" &&
        tag.uri === svgNamespace &&
        tag.attributes.xmlns?.value === svgNamespace;
    if (element !== undefined) return;
    const name = tag.local.toLowerCase();
    if (name === "script" || name === "foreignobject") {
      element = `${appUiIcon.source} has a <${tag.name}> element. Remove it; an icon can't run scripts or embed other content.`;
      return;
    }
    for (const attribute of Object.values(tag.attributes)) {
      const attributeName = attribute.local.toLowerCase();
      if (attributeName.startsWith("on")) {
        element = `${appUiIcon.source} has an ${attribute.name} attribute on <${tag.name}>. Remove it; an icon can't run scripts.`;
        return;
      }
      if (attributeName === "href" && !attribute.value.trim().startsWith("#")) {
        element = `${appUiIcon.source} links <${tag.name}> to ${attribute.value}. Link only to an element in the icon itself, such as href="#shape"; an icon can't load other files.`;
        return;
      }
    }
  });
  Result.try(() => parser.write(content).close());
  if (doctype)
    return `${appUiIcon.source} declares a DOCTYPE. Remove it; an icon can't declare a DOCTYPE or entities.`;
  if (malformed !== undefined || root === undefined)
    return `${appUiIcon.source} is not well-formed XML: ${malformed ?? "it has no root element"}. Write it as an SVG file, as a vector editor exports it.`;
  if (!root) return shapeRequired;
  if (instruction !== undefined)
    return `${appUiIcon.source} has a <?${instruction}?> instruction. Remove it; an icon can't load stylesheets or other files.`;
  return element;
};
