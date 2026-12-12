export { takesBuiltInBuild } from "@executor-js/sdk/page-route";

/** The file an app's preview starts from, beside its `index.ts`. */
export const PREVIEW_SOURCE = "preview.ts";

/** An app the host builds a preview of: one with `preview.ts` and a page of its own. */
export const takesPreview = (files: Readonly<Record<string, string>>) =>
  files[PREVIEW_SOURCE] !== undefined && files["ui/index.html"] !== undefined;
