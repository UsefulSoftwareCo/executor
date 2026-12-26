import type { Page, Request } from "playwright-core";
import { snapshot, target, type SnapshotNode } from "./primitives.ts";

const maxClosest = 3;
const maxChanges = 60;
const quietMs = 300;
const settleMs = 3000;
const words = /[\p{L}\p{N}]{2,}/gu;
const selectorSyntax =
  /::?[a-z-]+|\b(?:aria|label|labelledby|data|test|testid|qa|cy|id|class|name|type|title|placeholder)\b/giu;
const pathOnly = /^:root(?: > :nth-child\(\d+\))*$/u;

type Cause = "none" | "several" | "hidden" | "disabled" | "blocked" | "other";
interface Problem {
  cause: Cause;
  matches: number;
  closest: SnapshotNode[];
}

const wanted = (selector: string) =>
  pathOnly.test(selector) ? [] : (selector.replace(selectorSyntax, " ").match(words) ?? []);

const matchedNodes = async (page: Page, origin: string, selector: string) => {
  const found = await target(page, selector).evaluateAll(
    (elements, limit) =>
      elements.slice(0, limit).map((element) => {
        let path = "";
        for (let node = element; node.parentElement; node = node.parentElement)
          path =
            " > :nth-child(" + (1 + [...node.parentElement.children].indexOf(node)) + ")" + path;
        return { role: element.localName, name: "", selector: ":root" + path };
      }),
    maxClosest,
  );
  const { nodes } = await snapshot(page, origin);
  return found.map((match) => nodes.find((node) => node.selector === match.selector) ?? match);
};

export const explain = async (
  page: Page,
  origin: string,
  { action, selector }: Readonly<Record<string, unknown>>,
): Promise<Problem | undefined> => {
  if (typeof selector !== "string") return undefined;
  const located = target(page, selector);
  const matches = await located.count();
  const problem = (cause: Cause, closest: SnapshotNode[] = []) => ({ cause, matches, closest });
  if (!matches) return problem("none", (await snapshot(page, origin, wanted(selector))).closest);
  if (matches > 1) return problem("several", await matchedNodes(page, origin, selector));
  if (!(await located.isVisible())) return problem("hidden");
  if (!(await located.isEnabled({ timeout: 500 }))) return problem("disabled");
  return problem(action === "click" || action === "hover" ? "blocked" : "other");
};

const settled = async (page: Page, pending: ReadonlySet<Request>, deadline: number) => {
  while (Date.now() < deadline) {
    const quiet = await page
      .evaluate(
        (ms) =>
          new Promise<boolean>((resolve) => {
            let changed = false;
            const observer = new MutationObserver(() => {
              changed = true;
            });
            observer.observe(document, {
              attributes: true,
              characterData: true,
              childList: true,
              subtree: true,
            });
            setTimeout(() => {
              observer.disconnect();
              resolve(!changed);
            }, ms);
          }),
        quietMs,
      )
      .catch(() => false);
    if (quiet && !pending.size) return;
  }
};

const withoutQuery = (url: string) => {
  const { origin, pathname } = new URL(url);
  return origin + pathname;
};

const without = (nodes: SnapshotNode[], others: SnapshotNode[]) => {
  const key = ({ role, name }: SnapshotNode) => role + "\n" + name;
  const counts = new Map<string, number>();
  for (const node of others) counts.set(key(node), (counts.get(key(node)) ?? 0) + 1);
  return nodes.filter((node) => {
    const left = counts.get(key(node)) ?? 0;
    counts.set(key(node), left - 1);
    return left <= 0;
  });
};

export const changeLog = async (page: Page, origin: string, end: number) => {
  const pending = new Set<Request>();
  const begin = (request: Request) => {
    if (["document", "fetch", "xhr"].includes(request.resourceType())) pending.add(request);
  };
  const finish = (request: Request) => void pending.delete(request);
  const settle = () => settled(page, pending, Math.min(end, Date.now() + settleMs));
  const look = async () => ({ url: page.url(), ...(await snapshot(page, origin)) });
  page.on("request", begin);
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);
  const close = () => {
    page.off("request", begin);
    page.off("requestfinished", finish);
    page.off("requestfailed", finish);
  };
  try {
    await settle();
    let before = await look();
    return {
      close,
      async next() {
        await settle();
        const after = await look();
        const added = without(after.nodes, before.nodes);
        const removed = without(before.nodes, after.nodes);
        const change = {
          ...(after.url === before.url ? {} : { url: withoutQuery(after.url) }),
          added: added.slice(0, maxChanges),
          removed: removed.slice(0, maxChanges).map(({ role, name }) => ({ role, name })),
          truncated:
            before.truncated ||
            after.truncated ||
            Math.max(added.length, removed.length) > maxChanges,
        };
        before = after;
        return change;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
};
