import { useState } from "react";
import { useHydrated } from "./hydrated.ts";

export type AppsView = "cards" | "list";

const viewKey = "executor.apps.view";

export const markSavedAppsView = `(() => {
try {
if (localStorage.getItem("${viewKey}") === "cards") document.documentElement.setAttribute("data-saved-apps-view", "cards");
} catch {}
})();`;

const savedView = (): AppsView => {
  try {
    return localStorage.getItem(viewKey) === "cards" ? "cards" : "list";
  } catch {
    return "list";
  }
};

export const useAppsView = () => {
  const hydrated = useHydrated();
  const [chosen, setChosen] = useState<AppsView>();
  const view = chosen ?? (hydrated ? savedView() : undefined);
  const choose = (next: AppsView) => {
    setChosen(next);
    try {
      localStorage.setItem(viewKey, next);
    } catch {}
  };
  return [view, choose] as const;
};
