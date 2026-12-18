import type { DisplayFormat } from "@executor-js/ui/contracts/display";

export { viewerHeader, viewerChangedHeader } from "@executor-js/ui/contracts/viewer";

export interface DocumentApi {
  readonly apiFetch: typeof globalThis.fetch;
  readonly path: string;
  readonly display: DisplayFormat;
}
