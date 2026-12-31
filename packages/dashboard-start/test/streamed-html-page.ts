import { JSDOM } from "jsdom";
import { createElement, Suspense, use, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";

const element = (tag: string, home: string | undefined, ...children: ReadonlyArray<ReactNode>) =>
  createElement(tag, home === undefined ? null : { "data-home": home }, ...children);

export const places = {
  html: {
    panel: "section",
    around: (home: string, slot: ReactNode) => element("main", home, slot),
  },
  svg: { panel: "g", around: (home: string, slot: ReactNode) => element("svg", home, slot) },
  math: { panel: "mi", around: (home: string, slot: ReactNode) => element("math", home, slot) },
  table: {
    panel: "tbody",
    around: (home: string, slot: ReactNode) => element("table", home, slot),
  },
  rows: {
    panel: "tr",
    around: (home: string, slot: ReactNode) =>
      element("table", undefined, element("tbody", home, slot)),
  },
  columns: {
    panel: "col",
    around: (home: string, slot: ReactNode) =>
      element("table", undefined, element("colgroup", home, slot)),
  },
} as const;
export type Place = keyof typeof places;

const streamedPanels = async (
  inPlaces: ReadonlyArray<Place>,
  identifierPrefix: string,
): Promise<string> => {
  let sendPanels = () => {};
  const shellSent = new Promise<void>((resolve) => {
    sendPanels = resolve;
  });
  const Panel = ({ tag, name }: { readonly tag: string; readonly name: string }) => {
    use(shellSent);
    return createElement(tag, { "data-panel": name });
  };
  const stream = await renderToReadableStream(
    createElement(
      "html",
      { "data-hydrated": "", "data-settling": "0" },
      createElement(
        "body",
        null,
        inPlaces.map((place, index) => {
          const name = `${index} ${place}`;
          const { panel, around } = places[place];
          return createElement(
            "div",
            { key: name },
            around(
              name,
              createElement(
                Suspense,
                { fallback: null },
                createElement(Panel, { tag: panel, name }),
              ),
            ),
          );
        }),
      ),
    ),
    { identifierPrefix },
  );
  sendPanels();
  return new Response(stream).text();
};

export const openStreamedPanels = async (
  inPlaces: ReadonlyArray<Place>,
  identifierPrefix: string,
) => {
  const { window } = new JSDOM(await streamedPanels(inPlaces, identifierPrefix), {
    runScripts: "dangerously",
    pretendToBeVisual: true,
  });
  const { document } = window;
  const panels = () => [...document.querySelectorAll("[data-panel]")];
  const nameOf = (panel: Element) => panel.getAttribute("data-panel") ?? "";
  const inPage = (panel: Element) => panel.closest("[data-home]") !== null;
  return {
    matches: (selector: string) => document.querySelector(selector) !== null,
    placed: () => panels().filter(inPage).map(nameOf).toSorted(),
    parked: () =>
      panels()
        .filter((panel) => !inPage(panel))
        .map(nameOf)
        .toSorted(),
    drawAll: () => {
      for (const panel of panels())
        document
          .querySelector(`[data-home="${nameOf(panel)}"]`)
          ?.replaceChildren(panel.cloneNode(true));
    },
    nextReveal: () => new Promise((resolve) => window.requestAnimationFrame(resolve)),
    close: () => window.close(),
  };
};
