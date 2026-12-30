import { JSDOM } from "jsdom";

const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://dashboard.example.org",
  pretendToBeVisual: true,
});
Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  MutationObserver: window.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { followTranslatedTexts } = await import("../src/implementation/translated-pages.ts");
followTranslatedTexts();

export type Translator =
  | "replaces"
  | "inserts before, then removes"
  | "inserts after, then removes";

export const translate = (page: Element, translator: Translator) => {
  const texts = window.document.createTreeWalker(page, window.NodeFilter.SHOW_TEXT);
  const found: Array<Node> = [];
  while (texts.nextNode() !== null)
    if (texts.currentNode.parentElement?.closest("font") === null) found.push(texts.currentNode);
  for (const text of found) {
    const outer = window.document.createElement("font");
    const inner = window.document.createElement("font");
    inner.textContent = `[${text.textContent}]`;
    outer.append(inner);
    if (translator === "replaces") text.parentNode?.replaceChild(outer, text);
    else {
      text.parentNode?.insertBefore(
        outer,
        translator === "inserts before, then removes" ? text : text.nextSibling,
      );
      text.parentNode?.removeChild(text);
    }
  }
};

export const removeStranger = (page: Element) => {
  try {
    page.removeChild(window.document.createTextNode("never here"));
    return "removed";
  } catch {
    return "refused";
  }
};

export const shownPage = async (first: React.ReactNode) => {
  const page = window.document.createElement("main");
  window.document.body.append(page);
  page.innerHTML = renderToString(first);
  const root = await act(async () => hydrateRoot(page, first));
  return {
    page,
    show: async (view: React.ReactNode) => {
      try {
        await act(async () => root.render(view));
        return "shown";
      } catch {
        return "crashed";
      }
    },
  };
};
