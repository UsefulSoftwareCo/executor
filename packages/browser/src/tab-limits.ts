import type { Page } from "playwright-core";
import { viewerExtension } from "./browse.ts";
import type { TabRule } from "./capture-extension.ts";
import { anyPublicSite, type OriginPolicy } from "./policy.ts";
import { inExtension, targetOf } from "./tab-capture.ts";

const resourceTypes = [
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "websocket",
  "webtransport",
  "webbundle",
  "other",
];
const noTab = -1;

const escaped = (text: string) => text.replaceAll(".", "\\.");
const reach = (origin: string) => {
  const host = origin.slice("https://".length);
  return (
    "^(https|wss)://" +
    (host.startsWith("*.") ? "[a-z0-9-]+" + escaped(host.slice(1)) : escaped(host)) +
    "/"
  );
};

export const tabRules = (tabs: readonly { id: string; access: OriginPolicy }[]): TabRule[] => {
  const free = tabs.filter(({ access }) => access === anyPublicSite).map(({ id }) => id);
  const limited = new Map<string, { origins: readonly string[]; ids: string[] }>();
  for (const { id, access } of tabs) {
    if (access === anyPublicSite) continue;
    const group = limited.get(String(access)) ?? { origins: access, ids: [] };
    group.ids.push(id);
    limited.set(String(access), group);
  }
  if (!limited.size) return [];
  const groups = [...limited.values()];
  const origins = [...new Set(groups.flatMap((group) => group.origins))];
  // external: This matches subdomains too. A worker of any other site cannot come from a limited tab.
  const initiatorDomains = [
    ...new Set(origins.map((origin) => origin.replace(/^https:\/\/(?:\*\.)?/u, ""))),
  ];
  const worker = { tabs: [noTab] satisfies [-1], initiatorDomains, resourceTypes };
  return [
    { allow: false, exceptTabs: [noTab, ...free], resourceTypes },
    ...groups.flatMap((group) =>
      group.origins.map((origin) => ({
        allow: true,
        tabs: group.ids,
        regexFilter: reach(origin),
        resourceTypes,
      })),
    ),
    { allow: false, ...worker },
    ...origins.map((origin) => ({ allow: true, ...worker, regexFilter: reach(origin) })),
  ];
};

const apply = async (page: Page, rules: TabRule[]) => {
  const extension = viewerExtension(page);
  if (!extension) throw new Error("Missing browser extension");
  const expression = `executorCapture.limit(${JSON.stringify(rules)})`;
  const result = await inExtension(page, extension, expression);
  if (typeof result !== "object" || !result || !("limited" in result))
    throw new Error("Tab limits refused");
};

// external: Tabs share their profile's proxy, so only these rules can hold each one to its own sites. An unlisted tab,
// such as a popup that just opened, reaches nothing.
export const limitTabs = async (tabs: ReadonlyMap<Page, OriginPolicy>) => {
  const open: { page: Page; access: OriginPolicy; id: string }[] = [];
  for (const [page, access] of tabs) {
    const target = await targetOf(page).catch(() => undefined);
    if (target) open.push({ page, access, id: target.targetId });
  }
  const [first] = open;
  if (first) await apply(first.page, tabRules(open));
};
export const liftLimits = (page: Page) => apply(page, []);
