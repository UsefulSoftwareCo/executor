import type { listingPageMeta } from "./public-listing.ts";

interface PageElement {
  readonly setAttribute: (name: string, value: string) => unknown;
  readonly setInnerContent: (content: string) => unknown;
}
declare class HTMLRewriter {
  on(selector: string, handlers: { readonly element: (element: PageElement) => void }): this;
  transform(response: Response): Response;
}

type ListingPageMeta = ReturnType<typeof listingPageMeta>;

const attribute = (name: string, value: string) => ({
  element: (element: PageElement) => {
    element.setAttribute(name, value);
  },
});

const templateValidators = ["etag", "last-modified"];

export const withListingMeta = (page: Response, meta: ListingPageMeta): Response => {
  const rewritten = new HTMLRewriter()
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
    .transform(page);
  const headers = new Headers(rewritten.headers);
  for (const header of templateValidators) headers.delete(header);
  return new Response(rewritten.body, { status: rewritten.status, headers });
};
