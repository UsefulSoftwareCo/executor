import { managedBrowserHost } from "../../packages/apps/src/contracts/browser.ts";
import { expect, it } from "@effect/vitest";
import { relaySecretHeader, viewerActions } from "../../packages/browser/src/policy.ts";
import { viewType } from "../../packages/browser/src/stream.ts";
import { codecNames } from "../../packages/browser/src/viewer-tabs.ts";
import { BrowserViewerAction } from "../../packages/sdk/src/contracts/provider.ts";
import { viewType as relayedType } from "../../packages/sdk/src/implementation/browser-service.ts";
import {
  forManagedBrowser,
  managedBrowserSecretHeader,
} from "../../packages/sdk/src/implementation/managed-browser.ts";
import { codecs } from "../../packages/ui/src/implementation/dashboard/browser-pixels.ts";
import { viewType as shownType } from "../../packages/ui/src/implementation/dashboard/browser-view.ts";

// external: The browser image cannot import workspace packages, so both sides keep their own copy.
it("agrees on the values the app, the host and the browser service exchange", () => {
  expect(viewerActions).toEqual(BrowserViewerAction.literals);
  expect(relaySecretHeader).toBe(managedBrowserSecretHeader);
  expect([relayedType, shownType]).toEqual([viewType, viewType]);
  expect(codecs).toEqual(codecNames);
  expect(forManagedBrowser(new URL(`https://${managedBrowserHost}/mcp`))).toBe(true);
});
