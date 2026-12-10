import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { RegistryProvider, useAtomValue } from "@effect/atom-react";
import { Cause, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  type PackageName,
  registryListingLookupNames,
  registryPublicationPath,
} from "@executor-js/sdk/core";
import { ReadmeMarkdown } from "@executor-js/ui/components/readme-markdown";
import {
  buildInstallPrompt,
  explorePreviewUrl,
  ExploreListing,
  type ExploreReadError,
  type ExploreScreenshot,
  formatLabelTitle,
  formatPublicationTitle,
  publicApps,
  publicApp,
  publicAppReadme,
  publicAppsLocation,
  rankExplorePublications,
} from "../contracts/public-apps.ts";
import {
  PreviewStage,
  PreviewStageLoader,
  previewStageSlotClassName,
} from "./app-preview-stage.tsx";

const communityDomain = ".executor.community";
function packageParts(name: string) {
  const scope = name.slice(1, name.indexOf("/"));
  const label = name.slice(name.indexOf("/") + 1);
  return {
    label,
    publisher: scope.endsWith(communityDomain) ? scope.slice(0, -communityDomain.length) : scope,
  };
}

function SearchIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className="pointer-events-none size-4 shrink-0 fill-none stroke-current stroke-[1.6]"
    >
      <circle cx="9" cy="9" r="5.5" />
      <path d="m13.2 13.2 3.3 3.3" strokeLinecap="round" />
    </svg>
  );
}

const iconTintCache = new Map<string, string | null>();

function sampleIconTint(image: HTMLImageElement, src: string): string | null {
  const cached = iconTintCache.get(src);
  if (cached !== undefined) return cached;
  let result: string | null = null;
  try {
    const size = 24;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx !== null) {
      ctx.drawImage(image, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);
      const buckets = Array.from({ length: 12 }, () => ({ r: 0, g: 0, b: 0, w: 0 }));
      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] ?? 0;
        if (alpha < 120) continue;
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const chroma = max - min;
        if (chroma < 28 || max < 24 || min > 235) continue;
        let hue = 0;
        if (max === r) hue = ((g - b) / chroma + (g < b ? 6 : 0)) * 60;
        else if (max === g) hue = ((b - r) / chroma + 2) * 60;
        else hue = ((r - g) / chroma + 4) * 60;
        const bucket = buckets[Math.floor(hue / 30) % 12]!;
        const weight = (chroma / 255) * (alpha / 255);
        bucket.r += r * weight;
        bucket.g += g * weight;
        bucket.b += b * weight;
        bucket.w += weight;
      }
      let best = buckets[0]!;
      for (const bucket of buckets) {
        if (bucket.w > best.w) best = bucket;
      }
      if (best.w > 0.35) {
        result = `${Math.round(best.r / best.w)}, ${Math.round(best.g / best.w)}, ${Math.round(best.b / best.w)}`;
      }
    }
  } catch {
    result = null;
  }
  if (iconTintCache.size >= 250) {
    const oldest = iconTintCache.keys().next().value;
    if (oldest !== undefined) iconTintCache.delete(oldest);
  }
  iconTintCache.set(src, result);
  return result;
}

const publishedDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const explorePageSize = 33;

function readBootstrappedListing(
  candidates: ReadonlyArray<PackageName>,
): ExploreListing | undefined {
  if (typeof document === "undefined") return undefined;
  const script = document.getElementById("__executor_listing__");
  if (script === null || script.textContent === null || script.textContent === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(script.textContent);
    const decoded = Schema.decodeUnknownOption(ExploreListing)(parsed);
    if (Option.isSome(decoded) && candidates.includes(decoded.value.name)) return decoded.value;
  } catch {
    return undefined;
  }
  return undefined;
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

function usePageTitle(title: string, pathname?: string) {
  useEffect(() => {
    document.title = `${title} — Executor`;
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (canonical !== null) {
      const url = new URL(canonical.href);
      url.pathname = pathname ?? window.location.pathname;
      canonical.href = url.href;
    }
  }, [title, pathname]);
}

function RegistryQuery<A>({
  result,
  children,
  pending,
}: {
  readonly result: AsyncResult.AsyncResult<A, ExploreReadError>;
  readonly children: (value: A) => ReactNode;
  readonly pending: ReactNode;
}) {
  const data = AsyncResult.value(result);
  return (
    <>
      {AsyncResult.isFailure(result) && <ReadFailure cause={result.cause} />}
      {Option.isSome(data) ? children(data.value) : !AsyncResult.isFailure(result) && pending}
    </>
  );
}

function ReadFailure({ cause }: { readonly cause: Cause.Cause<ExploreReadError> }) {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return (
    <div role="alert" className="mb-6 rounded-lg border border-rule p-5 text-sm leading-6">
      <p>
        {error?.reason === "not-found"
          ? "This app is no longer published. Existing copies are unchanged."
          : "The published app could not be loaded. Try again."}
      </p>
      <button
        type="button"
        className="mt-3 underline underline-offset-4"
        onClick={() => window.location.reload()}
      >
        Reload
      </button>
    </div>
  );
}

export default function AppsDirectory() {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const [search, setSearch] = useState("");
  const [visibleCount, setVisibleCount] = useState(explorePageSize);
  const [visited, setVisited] = useState<Readonly<Record<string, ExploreListing>>>({});

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const handleSearch = useCallback((value: string) => {
    setSearch(value);
    setVisibleCount(explorePageSize);
  }, []);

  const handleLoadMore = useCallback(() => {
    setVisibleCount((count) => count + explorePageSize);
  }, []);

  const remember = useCallback((listing: ExploreListing) => {
    setVisited((current) => {
      const prev = current[listing.name];
      if (
        prev !== undefined &&
        prev.cid === listing.cid &&
        prev.publishedAt === listing.publishedAt
      )
        return current;
      return { ...current, [listing.name]: listing };
    });
  }, []);

  const forget = useCallback((candidates: ReadonlyArray<PackageName>) => {
    setVisited((current) => {
      if (!candidates.some((candidate) => candidate in current)) return current;
      const next = { ...current };
      for (const candidate of candidates) delete next[candidate];
      return next;
    });
  }, []);

  const navigate = useCallback((href: string, listing?: ExploreListing) => {
    if (listing !== undefined) {
      setVisited((current) =>
        current[listing.name] === listing ? current : { ...current, [listing.name]: listing },
      );
    }
    if (window.location.pathname !== href) window.history.pushState(null, "", href);
    setPathname(href);
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const location = publicAppsLocation(pathname);
  return (
    <RegistryProvider>
      {location.kind === "directory" ? (
        <Directory
          search={search}
          visibleCount={visibleCount}
          onSearch={handleSearch}
          onLoadMore={handleLoadMore}
          onNavigate={navigate}
        />
      ) : location.kind === "app" ? (
        <AppPage
          key={location.name}
          name={location.name}
          pathname={pathname}
          visited={visited}
          onRemember={remember}
          onForget={forget}
          onNavigate={navigate}
        />
      ) : (
        <>
          <h1 className="text-2xl font-semibold">App not found</h1>
          <a
            href="/explore"
            onClick={(event) => {
              if (!isPlainLeftClick(event)) return;
              event.preventDefault();
              navigate("/explore");
            }}
            className="mt-4 inline-block underline underline-offset-4"
          >
            Browse Explore
          </a>
        </>
      )}
    </RegistryProvider>
  );
}

function DirectoryFrame({
  search = "",
  onSearch,
  children,
}: {
  readonly search?: string;
  readonly onSearch?: (value: string) => void;
  readonly children: ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (onSearch === undefined) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        document.activeElement?.tagName === "INPUT" ||
        document.activeElement?.tagName === "TEXTAREA" ||
        (document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable)
      )
        return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onSearch]);

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-[clamp(1.75rem,3vw,2.25rem)] font-semibold tracking-tight text-ink">
          Explore
        </h1>
        <p className="mt-2 max-w-xl text-[15px] leading-6 text-ink-2">
          Discover open-source apps built for Executor and make your own copy.
        </p>
        <div className="mt-6 max-w-md">
          <label className="relative flex items-center text-ink-3">
            <span className="sr-only">Search apps</span>
            <span className="pointer-events-none absolute left-3">
              <SearchIcon />
            </span>
            <input
              ref={inputRef}
              type="search"
              value={search}
              onChange={(event) => onSearch?.(event.target.value)}
              disabled={onSearch === undefined}
              placeholder="Search apps…"
              className="w-full rounded-lg border border-rule bg-surface py-2 pl-9 pr-9 text-sm text-ink placeholder:text-ink-3 transition-colors focus:border-rule-strong focus-visible:outline-ink"
            />
            {search === "" && (
              <kbd
                aria-hidden
                className="pointer-events-none absolute right-2.5 hidden rounded border border-rule bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] leading-none text-ink-3 sm:inline-block"
              >
                /
              </kbd>
            )}
          </label>
        </div>
      </header>
      <section aria-label="Explore apps">{children}</section>
    </div>
  );
}

function Placeholder({ className }: { readonly className: string }) {
  return (
    <span aria-hidden className={`block rounded bg-rule motion-safe:animate-pulse ${className}`} />
  );
}

function DirectoryCardsLoading() {
  return (
    <div role="status" aria-label="Loading apps">
      <span className="sr-only">Loading apps…</span>
      <div aria-hidden className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: explorePageSize }, (_, index) => (
          <div key={index}>
            <div className="flex aspect-[16/10] items-center justify-center rounded-xl border border-rule bg-surface-2">
              <Placeholder className="size-14 rounded-2xl" />
            </div>
            <div className="mt-2.5 px-0.5">
              <div className="flex h-5 items-center justify-between gap-2">
                <Placeholder className="h-3.5 w-28" />
                <Placeholder className="h-3 w-20" />
              </div>
              <div className="mt-0.5 flex h-5 items-center">
                <Placeholder className="h-3 w-4/5" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AppsDirectoryLoading() {
  return (
    <DirectoryFrame>
      <DirectoryCardsLoading />
    </DirectoryFrame>
  );
}

function AppIconBadge({
  src,
  title,
  size,
  lazy = false,
  onTint,
}: {
  readonly src: string | null | undefined;
  readonly title: string;
  readonly size: "sm" | "md" | "lg";
  readonly lazy?: boolean;
  readonly onTint?: (tint: string | null) => void;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (src && failedSrc !== src) {
    const frameSize =
      size === "sm"
        ? "size-12 rounded-xl p-1.5"
        : size === "md"
          ? "size-14 rounded-2xl p-2"
          : "size-16 rounded-2xl p-2.5";
    return (
      <span
        className={`${frameSize} inline-flex shrink-0 items-center justify-center overflow-hidden border border-rule bg-white shadow-[0_8px_24px_rgba(0,0,0,0.08),0_2px_6px_rgba(0,0,0,0.04)]`}
      >
        <img
          src={src}
          alt=""
          loading={lazy ? "lazy" : undefined}
          crossOrigin="anonymous"
          onLoad={(event) => {
            if (onTint !== undefined) onTint(sampleIconTint(event.currentTarget, src));
          }}
          onError={() => setFailedSrc(src)}
          className="size-full rounded-lg object-contain"
        />
      </span>
    );
  }
  const monoSize =
    size === "sm"
      ? "size-12 rounded-xl text-lg shadow-[0_6px_16px_rgba(0,0,0,0.08)]"
      : size === "md"
        ? "size-14 rounded-2xl text-xl shadow-[0_8px_24px_rgba(0,0,0,0.08)]"
        : "size-16 rounded-2xl text-2xl shadow-[0_8px_24px_rgba(0,0,0,0.08)]";
  return (
    <span
      aria-hidden
      className={`${monoSize} inline-flex shrink-0 items-center justify-center bg-ink font-semibold text-surface`}
    >
      {(Array.from(title)[0] ?? "?").toUpperCase()}
    </span>
  );
}

function ColorWashSurface({
  tint,
  className,
  children,
}: {
  readonly tint: string | null;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const wash =
    tint !== null
      ? `radial-gradient(circle at 50% 45%, rgba(${tint}, 0.18), transparent 72%)`
      : "radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--color-ink) 7%, transparent), transparent 72%)";
  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden border border-rule bg-surface-2 ${className}`}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{ backgroundImage: wash }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-55 [background-image:linear-gradient(var(--color-rule)_1px,transparent_1px),linear-gradient(90deg,var(--color-rule)_1px,transparent_1px)] [background-size:16px_16px]"
      />
      <div className="relative z-10">{children}</div>
    </div>
  );
}

function CarouselArrowIcon({ direction }: { readonly direction: "prev" | "next" }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="size-4">
      <path
        d={direction === "prev" ? "M10 3.5 5.5 8 10 12.5" : "M6 3.5 10.5 8 6 12.5"}
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ScreenshotShowcase({
  screenshots,
  title,
}: {
  readonly screenshots: ReadonlyArray<ExploreScreenshot>;
  readonly title: string;
}) {
  const [selected, setSelected] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const active = screenshots[selected] ?? screenshots[0]!;
  const hasMultiple = screenshots.length > 1;
  const showPrev = () =>
    setSelected((index) => (index - 1 + screenshots.length) % screenshots.length);
  const showNext = () => setSelected((index) => (index + 1) % screenshots.length);
  const ratio =
    active.aspectRatio !== undefined
      ? `${active.aspectRatio.width} / ${active.aspectRatio.height}`
      : "16 / 10";

  useEffect(() => {
    if (!zoomed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setZoomed(false);
      else if (event.key === "ArrowRight" && hasMultiple)
        setSelected((index) => (index + 1) % screenshots.length);
      else if (event.key === "ArrowLeft" && hasMultiple)
        setSelected((index) => (index - 1 + screenshots.length) % screenshots.length);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomed, hasMultiple, screenshots.length]);

  const arrowClassName =
    "absolute top-1/2 z-10 -translate-y-1/2 flex size-9 items-center justify-center rounded-full border border-white/15 bg-black/65 text-white shadow-md backdrop-blur-sm transition-all duration-150 hover:bg-black/85 focus-visible:outline-white";

  return (
    <div>
      <div className="group relative">
        <button
          type="button"
          onClick={() => setZoomed(true)}
          aria-label={active.alt ?? `View ${title} screenshot`}
          className="block w-full overflow-hidden rounded-2xl border border-rule bg-surface-2 text-left transition-colors hover:border-rule-strong focus-visible:outline-ink"
        >
          <div
            className="flex max-h-[580px] w-full items-center justify-center"
            style={{ aspectRatio: ratio }}
          >
            <img
              src={active.url}
              alt={active.alt ?? `${title} screenshot ${selected + 1}`}
              className="size-full object-contain"
            />
          </div>
        </button>
        {hasMultiple && (
          <>
            <button
              type="button"
              onClick={showPrev}
              aria-label="Previous screenshot"
              className={`${arrowClassName} left-3 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-90`}
            >
              <CarouselArrowIcon direction="prev" />
            </button>
            <button
              type="button"
              onClick={showNext}
              aria-label="Next screenshot"
              className={`${arrowClassName} right-3 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-90`}
            >
              <CarouselArrowIcon direction="next" />
            </button>
          </>
        )}
      </div>
      {hasMultiple && (
        <div
          className="mt-3 flex gap-2.5 overflow-x-auto pb-1"
          role="tablist"
          aria-label="App screenshots"
        >
          {screenshots.map((shot, index) => (
            <button
              key={shot.cid}
              type="button"
              role="tab"
              aria-selected={index === selected}
              onClick={() => setSelected(index)}
              className={`relative h-14 w-24 shrink-0 overflow-hidden rounded-lg border bg-surface-2 transition-colors focus-visible:outline-ink ${
                index === selected
                  ? "border-ink ring-1 ring-ink"
                  : "border-rule opacity-75 hover:border-rule-strong hover:opacity-100"
              }`}
            >
              <img
                src={shot.url}
                alt={shot.alt ?? `${title} screenshot ${index + 1}`}
                loading="lazy"
                className="size-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
      {zoomed && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${title} screenshot`}
          onClick={() => setZoomed(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 sm:p-8"
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="group relative max-h-full max-w-6xl"
          >
            <img
              src={active.url}
              alt={active.alt ?? `${title} screenshot ${selected + 1}`}
              className="max-h-[85vh] max-w-full rounded-xl border border-white/15 bg-surface object-contain shadow-2xl"
            />
            {hasMultiple && (
              <>
                <button
                  type="button"
                  onClick={showPrev}
                  aria-label="Previous screenshot"
                  className={`${arrowClassName} left-3 opacity-85 hover:opacity-100`}
                >
                  <CarouselArrowIcon direction="prev" />
                </button>
                <button
                  type="button"
                  onClick={showNext}
                  aria-label="Next screenshot"
                  className={`${arrowClassName} right-3 opacity-85 hover:opacity-100`}
                >
                  <CarouselArrowIcon direction="next" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setZoomed(false)}
              className="absolute right-3 top-3 rounded-lg bg-black/75 px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ExploreCard({
  listing,
  onNavigate,
}: {
  readonly listing: ExploreListing;
  readonly onNavigate: (href: string, listing?: ExploreListing) => void;
}) {
  const [tint, setTint] = useState<string | null>(null);
  const title = formatPublicationTitle(listing);
  const { publisher } = packageParts(listing.name);
  const href = registryPublicationPath(listing.name);

  return (
    <a
      href={href}
      title={listing.name}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        onNavigate(href, listing);
      }}
      className="group block focus-visible:outline-ink"
    >
      <ColorWashSurface
        tint={tint}
        className="aspect-[16/10] rounded-xl transition-colors duration-150 group-hover:border-rule-strong"
      >
        <div className="transition-transform duration-150 group-hover:scale-[1.04]">
          <AppIconBadge src={listing.icon?.url} title={title} size="md" lazy onTint={setTint} />
        </div>
      </ColorWashSurface>
      <div className="mt-2.5 px-0.5">
        <div className="flex h-5 items-baseline justify-between gap-2">
          <h2 className="truncate text-[14px] font-medium leading-5 text-ink">{title}</h2>
          <span className="shrink-0 truncate text-[13px] leading-5 text-ink-3">@{publisher}</span>
        </div>
        <p className="mt-0.5 h-5 truncate text-[13px] leading-5 text-ink-2">
          {listing.description || "\u00a0"}
        </p>
      </div>
    </a>
  );
}

function InfiniteScrollSentinel({
  loadedCount,
  remaining,
  onLoadMore,
}: {
  readonly loadedCount: number;
  readonly remaining: number;
  readonly onLoadMore: () => void;
}) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const supportsObserver = typeof IntersectionObserver !== "undefined";

  useEffect(() => {
    const node = sentinelRef.current;
    if (node === null || !supportsObserver) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
      },
      { rootMargin: "400px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadedCount, onLoadMore, supportsObserver]);

  return (
    <div ref={sentinelRef} className="mt-6 flex min-h-8 items-center justify-center">
      {!supportsObserver && (
        <button
          type="button"
          onClick={onLoadMore}
          className="rounded-lg border border-rule px-4 py-2 text-sm text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
        >
          Show {Math.min(explorePageSize, remaining)} more
        </button>
      )}
    </div>
  );
}

function Directory({
  search,
  visibleCount,
  onSearch,
  onLoadMore,
  onNavigate,
}: {
  readonly search: string;
  readonly visibleCount: number;
  readonly onSearch: (value: string) => void;
  readonly onLoadMore: () => void;
  readonly onNavigate: (href: string, listing?: ExploreListing) => void;
}) {
  usePageTitle("Explore", "/explore");
  const result = useAtomValue(publicApps);
  return (
    <DirectoryFrame search={search} onSearch={onSearch}>
      <RegistryQuery result={result} pending={<DirectoryCardsLoading />}>
        {(listings) => {
          const { featured, rest } = rankExplorePublications(listings, search);
          const ordered = [...featured, ...rest];
          const visible = ordered.slice(0, visibleCount);
          const remaining = ordered.length - visible.length;
          return ordered.length === 0 ? (
            <p className="flex min-h-40 items-center justify-center rounded-xl border border-rule p-8 text-center text-sm text-ink-2">
              {listings.length === 0
                ? "No apps have been published yet."
                : "No matching apps. Try another search."}
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {visible.map((listing) => (
                  <ExploreCard key={listing.name} listing={listing} onNavigate={onNavigate} />
                ))}
              </div>
              {remaining > 0 && (
                <InfiniteScrollSentinel
                  loadedCount={visible.length}
                  remaining={remaining}
                  onLoadMore={onLoadMore}
                />
              )}
            </>
          );
        }}
      </RegistryQuery>
    </DirectoryFrame>
  );
}

function AppPage({
  name,
  pathname,
  visited,
  onRemember,
  onForget,
  onNavigate,
}: {
  readonly name: PackageName;
  readonly pathname: string;
  readonly visited: Readonly<Record<string, ExploreListing>>;
  readonly onRemember: (listing: ExploreListing) => void;
  readonly onForget: (candidates: ReadonlyArray<PackageName>) => void;
  readonly onNavigate: (href: string, listing?: ExploreListing) => void;
}) {
  const candidates = registryListingLookupNames(name);
  const displayName = candidates[0] ?? name;
  const seed =
    candidates.map((candidate) => visited[candidate]).find((item) => item !== undefined) ??
    readBootstrappedListing(candidates);
  const result = useAtomValue(publicApp(name));
  const data = AsyncResult.value(result);
  const live = Option.isSome(data)
    ? (data.value.find((item) => candidates.includes(item.name)) ?? data.value[0])
    : undefined;

  usePageTitle(
    live !== undefined
      ? formatPublicationTitle(live)
      : seed !== undefined
        ? formatPublicationTitle(seed)
        : displayName,
    pathname,
  );

  useEffect(() => {
    if (Option.isNone(data)) return;
    if (live !== undefined) onRemember(live);
    else onForget(registryListingLookupNames(name));
  }, [data, live, name, onForget, onRemember]);

  const listing = Option.isSome(data) ? live : seed;
  return (
    <>
      <BackToExplore onNavigate={onNavigate} />
      {AsyncResult.isFailure(result) && <ReadFailure cause={result.cause} />}
      {listing !== undefined ? (
        <AppPublication listing={listing} pathname={pathname} />
      ) : Option.isSome(data) ? (
        <>
          <h1 className="text-2xl font-semibold">This app is not published</h1>
          <p className="mt-3 text-sm leading-6 text-ink-2">
            The listing may have been removed. Existing copies are unchanged.
          </p>
        </>
      ) : (
        !AsyncResult.isFailure(result) && <PublicationLoading name={displayName} />
      )}
    </>
  );
}

function BackToExplore({
  onNavigate,
}: {
  readonly onNavigate?: (href: string, listing?: ExploreListing) => void;
}) {
  return (
    <a
      href="/explore"
      onClick={(event) => {
        if (onNavigate === undefined || !isPlainLeftClick(event)) return;
        event.preventDefault();
        onNavigate("/explore");
      }}
      className="mb-7 inline-flex min-h-9 items-center text-sm text-ink-2 hover:text-ink"
    >
      ← Explore
    </a>
  );
}

export function PublishedAppLoading() {
  return (
    <>
      <BackToExplore />
      <PublicationLoading />
    </>
  );
}

const stageGap = "mt-[22px] max-sm:mt-[18px]";
const readmeGap = "mt-[26px]";
const installButtonSize = "h-9 shrink-0 max-sm:h-11 max-sm:w-full";

function DetailHeader({
  icon,
  heading,
  meta,
  action,
  description,
}: {
  readonly icon: ReactNode;
  readonly heading: ReactNode;
  readonly meta: ReactNode;
  readonly action: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <header className="min-w-0">
      <div className="flex min-w-0 items-center justify-between gap-4 max-sm:flex-col max-sm:items-stretch max-sm:gap-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-3.5">
          {icon}
          <div className="min-w-0 flex-1">
            <div className="flex h-8 min-w-0 items-center">{heading}</div>
            <div className="mt-1 flex h-5 min-w-0 items-center">{meta}</div>
          </div>
        </div>
        {action}
      </div>
      {description}
    </header>
  );
}

function HeaderTitle({ children }: { readonly children: string }) {
  return (
    <h1
      title={children}
      className="truncate text-[28px] font-semibold leading-8 tracking-[-0.025em] text-ink max-sm:text-2xl"
    >
      {children}
    </h1>
  );
}

function HeaderMeta({ children }: { readonly children: string }) {
  return (
    <p className="truncate text-[13.5px] leading-5 text-ink-3 max-sm:text-[13px]">{children}</p>
  );
}

const leadClassName =
  "mt-4 max-w-[720px] text-[15.5px] leading-[26px] text-ink-2 max-sm:text-[14.5px] max-sm:leading-6";

function LeadDescription({ children }: { readonly children: string }) {
  return <p className={leadClassName}>{children}</p>;
}

function PublicationLoading({ name }: { readonly name?: string }) {
  const parts = name === undefined ? undefined : packageParts(name);
  return (
    <div role="status" aria-label="Loading app" data-explore-skeleton className="group/skeleton">
      <DetailHeader
        icon={<Placeholder className="size-12 shrink-0 rounded-xl" />}
        heading={
          parts === undefined ? (
            <Placeholder className="h-6 w-48 max-w-full" />
          ) : (
            <HeaderTitle>{formatLabelTitle(parts.label)}</HeaderTitle>
          )
        }
        meta={
          parts === undefined ? (
            <Placeholder className="h-3.5 w-56 max-w-full" />
          ) : (
            <HeaderMeta>{`@${parts.publisher}`}</HeaderMeta>
          )
        }
        action={<Placeholder className={`${installButtonSize} w-[169px] rounded-[9px]`} />}
        description={
          <>
            <div aria-hidden className="mt-4 max-w-[720px] group-data-[lead]/skeleton:hidden">
              <div className="flex h-[26px] items-center max-sm:h-6">
                <Placeholder className="h-4 w-full" />
              </div>
              <div className="flex h-[26px] items-center max-sm:h-6">
                <Placeholder className="h-4 w-2/3" />
              </div>
            </div>
            <p
              data-skeleton-lead
              className={`${leadClassName} hidden group-data-[lead=text]/skeleton:block`}
            />
          </>
        }
      />
      <div
        aria-hidden
        className={`${stageGap} ${previewStageSlotClassName} hidden group-data-[stage=preview]/skeleton:block`}
      >
        <div className="absolute inset-0 overflow-hidden rounded-2xl border border-rule [contain:layout_paint_size] max-sm:rounded-xl">
          <PreviewStageLoader />
        </div>
      </div>
      <div
        aria-hidden
        className={`${stageGap} hidden group-data-[stage=screenshots]/skeleton:block`}
      >
        <div className="overflow-hidden rounded-2xl border border-rule bg-surface-2">
          <div className="max-h-[580px] w-full [aspect-ratio:var(--shot-ratio,16/10)] motion-safe:animate-pulse" />
        </div>
        <div className="mt-3 hidden gap-2.5 pb-1 group-data-[thumbs]/skeleton:flex">
          {Array.from({ length: 3 }, (_, index) => (
            <Placeholder key={index} className="h-14 w-24 shrink-0 rounded-lg" />
          ))}
        </div>
      </div>
      <div
        aria-hidden
        className="mt-6 border-t border-rule group-data-[readme=none]/skeleton:hidden group-data-[stage=preview]/skeleton:hidden group-data-[stage=screenshots]/skeleton:hidden"
      />
      <section
        className="mt-6 group-data-[readme=none]/skeleton:hidden group-data-[stage=preview]/skeleton:mt-[26px] group-data-[stage=screenshots]/skeleton:mt-[26px]"
        aria-label="About this app"
      >
        <PublishedReadmeLoading />
      </section>
      <span className="sr-only">Loading app…</span>
    </div>
  );
}

function PublishedReadmeLoading() {
  return (
    <div role="status" aria-label="Loading app overview" className="max-w-2xl space-y-4">
      <Placeholder className="h-4 w-full" />
      <Placeholder className="h-4 w-11/12" />
      <Placeholder className="h-4 w-3/4" />
      <div className="space-y-3 pt-2">
        <Placeholder className="h-5 w-36" />
        <Placeholder className="h-4 w-5/6" />
        <Placeholder className="h-4 w-2/3" />
      </div>
      <span className="sr-only">Loading app overview…</span>
    </div>
  );
}

function publicationMeta(listing: ExploreListing): string {
  const { publisher } = packageParts(listing.name);
  if (listing.catalog !== undefined) return `@${publisher} · Catalog template`;
  const published = new Date(listing.publishedAt);
  return [
    `@${publisher}`,
    listing.version === "" ? undefined : `v${listing.version}`,
    Number.isNaN(published.getTime()) ? undefined : `Published ${publishedDate.format(published)}`,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}

function InstallButton({ listing }: { readonly listing: ExploreListing }) {
  const [label, setLabel] = useState("Install with your agent");
  const resetTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    },
    [],
  );

  return (
    <button
      type="button"
      className={`${installButtonSize} rounded-[9px] bg-ink px-[15px] text-[13.5px] font-medium text-surface transition-opacity hover:opacity-90`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(buildInstallPrompt(listing, window.location.origin));
          setLabel("Copied — paste in your agent");
          if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
          resetTimer.current = window.setTimeout(() => setLabel("Install with your agent"), 2500);
        } catch {
          setLabel("Could not copy");
        }
      }}
    >
      {label}
    </button>
  );
}

function AppPublication({
  listing,
  pathname,
}: {
  readonly listing: ExploreListing;
  readonly pathname: string;
}) {
  const title = formatPublicationTitle(listing);
  const previewUrl = explorePreviewUrl(listing, import.meta.env.PUBLIC_EXECUTOR_API_ORIGIN);
  const screenshots = listing.screenshots ?? [];

  usePageTitle(title, pathname);

  return (
    <div className="min-w-0 [overflow-x:clip]">
      <DetailHeader
        icon={<AppIconBadge src={listing.icon?.url} title={title} size="sm" />}
        heading={<HeaderTitle>{title}</HeaderTitle>}
        meta={<HeaderMeta>{publicationMeta(listing)}</HeaderMeta>}
        action={<InstallButton listing={listing} />}
        description={
          listing.description !== "" && <LeadDescription>{listing.description}</LeadDescription>
        }
      />
      {previewUrl !== undefined ? (
        <section className={stageGap} aria-label={`${title} interactive preview`}>
          <PreviewStage key={previewUrl} src={previewUrl} title={title} />
        </section>
      ) : screenshots.length > 0 ? (
        <div className={stageGap}>
          <ScreenshotShowcase screenshots={screenshots} title={title} />
        </div>
      ) : (
        listing.readme !== undefined && <div aria-hidden className="mt-6 border-t border-rule" />
      )}
      {listing.readme !== undefined && (
        <LoadedReadme
          url={listing.readme.url}
          className={previewUrl !== undefined || screenshots.length > 0 ? readmeGap : "mt-6"}
        />
      )}
    </div>
  );
}

function LoadedReadme({ url, className }: { readonly url: string; readonly className: string }) {
  const readme = useAtomValue(publicAppReadme(url));
  return (
    <RegistryQuery
      result={readme}
      pending={
        <section className={className} aria-label="About this app">
          <PublishedReadmeLoading />
        </section>
      }
    >
      {(content) =>
        content.trim() === "" ? null : (
          <section
            className={`${className} text-sm leading-7 text-ink-2`}
            aria-label="About this app"
          >
            <div className="max-w-3xl space-y-4 [&_a]:break-words [&_a]:underline [&_a]:decoration-rule-strong [&_a]:underline-offset-2 [&_a:hover]:text-ink [&_blockquote]:border-l-2 [&_blockquote]:border-rule-strong [&_blockquote]:pl-4 [&_blockquote]:text-ink-2 [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em] [&_code]:text-ink [&_h2]:pt-3 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-ink [&_h3]:pt-2 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-ink [&_h4]:pt-1 [&_h4]:text-sm [&_h4]:font-medium [&_h4]:text-ink [&_hr]:border-rule [&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-5 [&_strong]:font-medium [&_strong]:text-ink [&_table]:w-full [&_table]:border-collapse [&_table]:text-left [&_table]:text-xs [&_td]:border-b [&_td]:border-rule [&_td]:px-2 [&_td]:py-1.5 [&_th]:border-b [&_th]:border-rule [&_th]:px-2 [&_th]:py-1.5 [&_th]:font-medium [&_th]:text-ink [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
              <ReadmeMarkdown>{content}</ReadmeMarkdown>
            </div>
          </section>
        )
      }
    </RegistryQuery>
  );
}
