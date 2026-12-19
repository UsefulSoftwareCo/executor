import { lookup } from "node:dns/promises";
import { get } from "node:https";
import type { Route } from "playwright";
import { allowsImage } from "./policy.ts";
import { publicAddress } from "./proxy.ts";

const limit = 5 * 1024 * 1024;

const raster = async (url: URL) => {
  const cloud = process.env.BROWSER_CLOUDFLARE_EGRESS === "1";
  const endpoint = cloud ? new URL("/image", process.env.SNAPSHOT_URL) : url;
  const signal = AbortSignal.timeout(10000);
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    get(
      endpoint,
      {
        signal,
        ...(cloud
          ? {
              headers: {
                authorization: "Bearer " + process.env.SNAPSHOT_SECRET,
                "x-image-url": url.href,
              },
            }
          : {
              family: 4,
              lookup(host, _options, callback) {
                void lookup(host, { family: 4, all: true })
                  .then((rows) => {
                    if (!rows[0] || !rows.every((row) => publicAddress(row.address)))
                      throw new Error("Invalid image host");
                    callback(null, rows[0].address, 4);
                  })
                  .catch(() => callback(new Error("Image lookup failed"), "", 4));
              },
            }),
      },
      resolve,
    ).on("error", reject);
  });
  try {
    const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (response.statusCode !== 200 || !type || !/^image\/(?:jpeg|png|webp|gif|avif)$/u.test(type))
      throw new Error("Expected raster image");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const part of response) {
      size += part.length;
      if (size > limit) throw new Error("Image too large");
      chunks.push(part);
    }
    return {
      body: Buffer.concat(chunks),
      headers: {
        "content-type": type,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "cross-origin-resource-policy": "cross-origin",
      },
    };
  } finally {
    response.destroy();
  }
};

export const imageHandler = (patterns: readonly string[]) => {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async (route: Route) => {
    const request = route.request();
    const url = URL.parse(request.url());
    if (
      !url ||
      !allowsImage(patterns, url) ||
      request.method() !== "GET" ||
      request.resourceType() !== "image" ||
      request.isNavigationRequest() ||
      waiting.length >= 128
    )
      return route.abort("blockedbyclient");
    if (active >= 8) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      if (request.frame().page().isClosed()) throw new Error("Closed page");
      await route.fulfill(await raster(url));
    } catch {
      await route.abort("blockedbyclient").catch(() => undefined);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
};
