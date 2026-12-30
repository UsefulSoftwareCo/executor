const isTranslation = (node: Node | null | undefined): node is Node => node?.nodeName === "FONT";

// external: a browser's page translation puts a <font> in place of each text that React made, and React then fails to remove that text or to insert beside it. https://github.com/facebook/react/issues/11538
export const followTranslatedTexts = () => {
  const translations = new WeakMap<Node, Node>();
  const taken = new WeakSet<Node>();
  const follow = (changes: ReadonlyArray<MutationRecord>) => {
    for (const { addedNodes, previousSibling, nextSibling, removedNodes } of changes)
      for (const text of removedNodes) {
        if (text.nodeType !== Node.TEXT_NODE) continue;
        const translation = [...addedNodes, previousSibling, nextSibling]
          .filter(isTranslation)
          .find((font) => !taken.has(font));
        if (translation === undefined) continue;
        taken.add(translation);
        translations.set(text, translation);
      }
  };
  const observer = new MutationObserver(follow);
  observer.observe(document, { childList: true, subtree: true });
  const inPlaceOf = (parent: Node, node: Node) => {
    if (node.parentNode === parent) return node;
    follow(observer.takeRecords());
    const translation = translations.get(node);
    return translation?.parentNode === parent ? translation : node;
  };
  const { insertBefore, removeChild } = Node.prototype;
  Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
    removeChild.call(this, inPlaceOf(this, child));
    return child;
  };
  Node.prototype.insertBefore = function <T extends Node>(
    this: Node,
    node: T,
    before: Node | null,
  ): T {
    insertBefore.call(this, node, before && inPlaceOf(this, before));
    return node;
  };
};
