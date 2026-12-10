import type { ExploreListing } from "@executor-js/app-atproto/contracts";
import { serializeListingBootstrap, type listingPageMeta } from "./public-listing.ts";

interface PageElement {
  readonly setAttribute: (name: string, value: string) => unknown;
  readonly setInnerContent: (content: string) => unknown;
  readonly append: (content: string, options?: { readonly html?: boolean }) => unknown;
}
declare class HTMLRewriter {
  on(selector: string, handlers: { readonly element: (element: PageElement) => void }): this;
  transform(response: Response): Response;
}

type ListingPageMeta = ReturnType<typeof listingPageMeta>;

const escapeAttribute = (value: string) => value.replaceAll("&", "&amp;");

const attribute = (name: string, value: string) => ({
  element: (element: PageElement) => {
    element.setAttribute(name, escapeAttribute(value));
  },
});

const templateValidators = ["etag", "last-modified"];

const withoutValidators = (response: Response) => {
  const headers = new Headers(response.headers);
  for (const header of templateValidators) headers.delete(header);
  return new Response(response.body, { status: response.status, headers });
};

export const withListingUrl = (page: Response, canonical: string): Response =>
  withoutValidators(
    new HTMLRewriter()
      .on('link[rel="canonical"]', attribute("href", canonical))
      .on('meta[property="og:url"]', attribute("content", canonical))
      .transform(page),
  );

export const withListingMeta = (
  page: Response,
  meta: ListingPageMeta,
  listing: ExploreListing,
): Response =>
  withoutValidators(
    new HTMLRewriter()
      .on("head", {
        element: (element) => {
          element.append(
            `<script id="__executor_listing__" type="application/json">${serializeListingBootstrap(listing)}</script>`,
            { html: true },
          );
        },
      })
      .on("title", {
        element: (element) => {
          element.setInnerContent(meta.heading);
        },
      })
      .on('meta[name="description"]', attribute("content", meta.description))
      .on('link[rel="canonical"]', attribute("href", meta.canonical))
      .on('meta[property="og:url"]', attribute("content", meta.canonical))
      .on('meta[property="og:title"]', attribute("content", meta.heading))
      .on('meta[property="og:description"]', attribute("content", meta.description))
      .on('meta[property="og:image"]', attribute("content", meta.image))
      .on('meta[property="og:image:alt"]', attribute("content", meta.heading))
      .on('meta[name="twitter:title"]', attribute("content", meta.heading))
      .on('meta[name="twitter:description"]', attribute("content", meta.description))
      .on('meta[name="twitter:image"]', attribute("content", meta.image))
      .transform(page),
  );
