import "./apps-dom.ts";
import { withTsx } from "./tsx.ts";

Object.assign(globalThis, {
  DocumentFragment: document.defaultView?.DocumentFragment,
  Event: document.defaultView?.Event,
  HTMLFormElement: document.defaultView?.HTMLFormElement,
});

export const [{ AccountForm }, { OAuthFields }] = await withTsx(() =>
  Promise.all([
    import("@executor-js/ui/dashboard/account-form"),
    import("@executor-js/ui/dashboard/oauth-fields"),
  ]),
);
