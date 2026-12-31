/** The browser this package's page tests open pages in: the Chromium the preview tests use. */
import { chromium } from "playwright";

export type { Browser } from "playwright";

export const pageBrowser = () => chromium.launch();
