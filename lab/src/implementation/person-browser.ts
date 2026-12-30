import type { Browser, BrowserContextOptions } from "playwright";

export const personUserAgent = (own: string) => own.replaceAll("HeadlessChrome/", "Chrome/");

export const browserUserAgent = async (browser: Browser) => {
  const session = await browser.newBrowserCDPSession();
  try {
    const { userAgent } = await session.send("Browser.getVersion");
    return personUserAgent(userAgent);
  } finally {
    await session.detach();
  }
};

export const openPersonContext = async (browser: Browser, options: BrowserContextOptions) =>
  browser.newContext({ ...options, userAgent: await browserUserAgent(browser) });

export const openPersonPage = async (browser: Browser, options: BrowserContextOptions) =>
  browser.newPage({ ...options, userAgent: await browserUserAgent(browser) });
