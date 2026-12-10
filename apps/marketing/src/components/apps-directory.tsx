import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { RegistryProvider, useAtomValue } from "@effect/atom-react";
import { Cause, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  type PackageName,
  Publication,
  registryListingLookupNames,
  registryPublicationPath,
  type PublicationSnapshot,
  type RegistryError,
} from "@executor-js/sdk/core";
import { ReadmeMarkdown } from "@executor-js/ui/components/readme-markdown";
import {
  formatLabelTitle,
  formatPublicationTitle,
  publicApps,
  publicApp,
  publicAppFiles,
  publicAppIcon,
  publicAppsLocation,
  rankExplorePublications,
} from "../contracts/public-apps.ts";

const communityDomain = ".executor.community";
function packageParts(name: string) {
  const scope = name.slice(1, name.indexOf("/"));
  const label = name.slice(name.indexOf("/") + 1);
  const community = scope.endsWith(communityDomain);
  return {
    label,
    publisher: community ? scope.slice(0, -communityDomain.length) : scope,
    community,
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

function WarningIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className="size-3.5 shrink-0 fill-none stroke-[#f59e0b] stroke-[1.75]"
    >
      <path d="M10 3.5 2.5 16.5h15L10 3.5Z" strokeLinejoin="round" />
      <path d="M10 8.5v3.5M10 14.2v.3" strokeLinecap="round" />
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

function readBootstrappedPublication(
  candidates: ReadonlyArray<PackageName>,
): Publication | undefined {
  if (typeof document === "undefined") return undefined;
  const script = document.getElementById("__executor_listing__");
  if (script === null || script.textContent === null || script.textContent === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(script.textContent);
    const decoded = Schema.decodeUnknownOption(Publication)(parsed);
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
  readonly result: AsyncResult.AsyncResult<A, RegistryError>;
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

function ReadFailure({ cause }: { readonly cause: Cause.Cause<RegistryError> }) {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  return (
    <div role="alert" className="mb-6 rounded-lg border border-rule p-5 text-sm leading-6">
      <p>
        {error?.reason === "changed"
          ? "A new version has been published. Reload to see it."
          : error?.reason === "not-found"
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
  const [visited, setVisited] = useState<Readonly<Record<string, Publication>>>({});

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

  const remember = useCallback((publication: Publication) => {
    setVisited((current) => {
      const prev = current[publication.name];
      if (
        prev !== undefined &&
        prev.commit === publication.commit &&
        prev.title === publication.title &&
        prev.description === publication.description &&
        prev.publishedAt === publication.publishedAt
      )
        return current;
      return { ...current, [publication.name]: publication };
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

  const navigate = useCallback((href: string, publication?: Publication) => {
    if (publication !== undefined) {
      setVisited((current) =>
        current[publication.name] === publication
          ? current
          : { ...current, [publication.name]: publication },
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
  onTint,
}: {
  readonly src: string | null | undefined;
  readonly title: string;
  readonly size: "md" | "lg";
  readonly onTint?: (tint: string | null) => void;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (src && failedSrc !== src) {
    const frameSize = size === "md" ? "size-14 rounded-2xl p-2" : "size-16 rounded-2xl p-2.5";
    return (
      <span
        className={`${frameSize} inline-flex shrink-0 items-center justify-center overflow-hidden border border-rule bg-white shadow-[0_8px_24px_rgba(0,0,0,0.08),0_2px_6px_rgba(0,0,0,0.04)]`}
      >
        <img
          src={src}
          alt=""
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
    size === "md"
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

function LoadedAppIcon({
  name,
  commit,
  title,
  size,
  onTint,
}: {
  readonly name: string;
  readonly commit: string;
  readonly title: string;
  readonly size: "md" | "lg";
  readonly onTint?: (tint: string | null) => void;
}) {
  const icon = useAtomValue(publicAppIcon(name, commit));
  const src = Option.getOrUndefined(AsyncResult.value(icon));
  return <AppIconBadge src={src} title={title} size={size} onTint={onTint} />;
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

function ExploreCard({
  publication,
  onNavigate,
}: {
  readonly publication: Publication;
  readonly onNavigate: (href: string, publication?: Publication) => void;
}) {
  const cardRef = useRef<HTMLAnchorElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const [tint, setTint] = useState<string | null>(null);
  const title = formatPublicationTitle(publication);
  const { publisher } = packageParts(publication.name);
  const href = registryPublicationPath(publication.name);

  useEffect(() => {
    const node = cardRef.current;
    if (node === null || visible || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  return (
    <a
      ref={cardRef}
      href={href}
      title={publication.name}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        onNavigate(href, publication);
      }}
      className="group block focus-visible:outline-ink"
    >
      <ColorWashSurface
        tint={tint}
        className="aspect-[16/10] rounded-xl transition-colors duration-150 group-hover:border-rule-strong"
      >
        <div className="transition-transform duration-150 group-hover:scale-[1.04]">
          {visible ? (
            <LoadedAppIcon
              name={publication.name}
              commit={publication.commit}
              title={title}
              size="md"
              onTint={setTint}
            />
          ) : (
            <AppIconBadge src={null} title={title} size="md" />
          )}
        </div>
      </ColorWashSurface>
      <div className="mt-2.5 px-0.5">
        <div className="flex h-5 items-baseline justify-between gap-2">
          <h2 className="truncate text-[14px] font-medium leading-5 text-ink">{title}</h2>
          <span className="shrink-0 truncate text-[13px] leading-5 text-ink-3">@{publisher}</span>
        </div>
        <p className="mt-0.5 h-5 truncate text-[13px] leading-5 text-ink-2">
          {publication.description || "\u00a0"}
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
  readonly onNavigate: (href: string, publication?: Publication) => void;
}) {
  usePageTitle("Explore", "/explore");
  const result = useAtomValue(publicApps);
  return (
    <DirectoryFrame search={search} onSearch={onSearch}>
      <RegistryQuery result={result} pending={<DirectoryCardsLoading />}>
        {(publications) => {
          const { featured, rest } = rankExplorePublications(publications, search);
          const ordered = [...featured, ...rest];
          const visible = ordered.slice(0, visibleCount);
          const remaining = ordered.length - visible.length;
          return ordered.length === 0 ? (
            <p className="flex min-h-40 items-center justify-center rounded-xl border border-rule p-8 text-center text-sm text-ink-2">
              {publications.length === 0
                ? "No apps have been published yet."
                : "No matching apps. Try another search."}
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {visible.map((publication) => (
                  <ExploreCard
                    key={publication.name}
                    publication={publication}
                    onNavigate={onNavigate}
                  />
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
  readonly visited: Readonly<Record<string, Publication>>;
  readonly onRemember: (publication: Publication) => void;
  readonly onForget: (candidates: ReadonlyArray<PackageName>) => void;
  readonly onNavigate: (href: string, publication?: Publication) => void;
}) {
  const candidates = registryListingLookupNames(name);
  const displayName = candidates[0] ?? name;
  const seed =
    candidates.map((candidate) => visited[candidate]).find((item) => item !== undefined) ??
    readBootstrappedPublication(candidates);
  const result = useAtomValue(publicApp(name));
  const data = AsyncResult.value(result);
  const live = Option.isSome(data)
    ? data.value.find((item) => candidates.includes(item.name))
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

  const publication = Option.isSome(data) ? live : seed;
  return (
    <>
      <BackToExplore onNavigate={onNavigate} />
      {AsyncResult.isFailure(result) && <ReadFailure cause={result.cause} />}
      {publication !== undefined ? (
        <AppPublication publication={publication} pathname={pathname} />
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
  readonly onNavigate?: (href: string, publication?: Publication) => void;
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

function PublicationLoading({ name }: { readonly name?: string }) {
  return (
    <div role="status" aria-label="Loading app">
      <div className="mb-6 flex h-36 items-center justify-center rounded-2xl border border-rule bg-surface-2 sm:h-40">
        <Placeholder className="size-16 rounded-2xl" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          {name ? (
            <PublicationHeading name={name} />
          ) : (
            <Placeholder className="h-9 w-2/3 max-w-80" />
          )}
        </div>
        <Placeholder className="h-9 w-40" />
      </div>
      <div className="mt-4 max-w-2xl space-y-3">
        <Placeholder className="h-4 w-full" />
        <Placeholder className="h-4 w-2/3" />
      </div>
      <div className="mt-6 border-y border-rule py-3">
        <Placeholder className="h-4 w-48" />
      </div>
      <section className="mt-6" aria-label="About this app">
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
      <div className="pt-2 space-y-3">
        <Placeholder className="h-5 w-36" />
        <Placeholder className="h-4 w-5/6" />
        <Placeholder className="h-4 w-2/3" />
      </div>
      <span className="sr-only">Loading app overview…</span>
    </div>
  );
}

function PublicationHeading({ name, title }: { readonly name: string; readonly title?: string }) {
  const { label, publisher } = packageParts(name);
  const trimmedTitle = title?.trim();
  const heading =
    trimmedTitle !== undefined && trimmedTitle !== "" ? trimmedTitle : formatLabelTitle(label);
  return (
    <div className="min-w-0">
      <h1 className="break-words text-[clamp(1.5rem,2.6vw,2rem)] font-semibold leading-tight tracking-tight text-ink">
        {heading}
      </h1>
      <p className="mt-0.5 truncate text-sm text-ink-3" title={name}>
        @{publisher}
      </p>
    </div>
  );
}

function AppPublication({
  publication,
  pathname,
}: {
  readonly publication: typeof Publication.Type;
  readonly pathname: string;
}) {
  const source = useAtomValue(publicAppFiles(publication.name, publication.commit));
  const title = formatPublicationTitle(publication);
  const { community } = packageParts(publication.name);
  const [tint, setTint] = useState<string | null>(null);
  const [promptLabel, setPromptLabel] = useState("Install with your agent");
  const resetTimer = useRef<number | null>(null);

  usePageTitle(title, pathname);

  useEffect(
    () => () => {
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    },
    [],
  );

  const buildAgentPrompt = () => {
    const url = new URL(registryPublicationPath(publication.name), window.location.origin).href;
    return `Install the Executor app ${title} (${publication.name}, commit ${publication.commit}) from ${url}. Review it first before installing or connecting any accounts.`;
  };

  return (
    <>
      <ColorWashSurface tint={tint} className="mb-6 h-36 rounded-2xl sm:h-40">
        <LoadedAppIcon
          name={publication.name}
          commit={publication.commit}
          title={title}
          size="lg"
          onTint={setTint}
        />
      </ColorWashSurface>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <PublicationHeading name={publication.name} title={publication.title} />
        </div>
        <button
          type="button"
          className="shrink-0 rounded-lg bg-ink px-3.5 py-2 text-sm font-medium text-surface transition-opacity hover:opacity-90"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(buildAgentPrompt());
              setPromptLabel("Copied — paste in your agent");
              if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
              resetTimer.current = window.setTimeout(
                () => setPromptLabel("Install with your agent"),
                2500,
              );
            } catch {
              setPromptLabel("Could not copy");
            }
          }}
        >
          {promptLabel}
        </button>
      </div>
      {publication.description && (
        <p className="mt-4 max-w-2xl text-base leading-7 text-ink-2">{publication.description}</p>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-y border-rule py-3 text-xs text-ink-3">
        <span>Published {publishedDate.format(new Date(publication.publishedAt))}</span>
        {community && (
          <span
            role="note"
            className="inline-flex items-center gap-1.5 rounded-full border border-[#f59e0b]/35 bg-[#f59e0b]/10 px-2.5 py-0.5 text-[11px] font-medium text-ink-2"
          >
            <WarningIcon />
            Not reviewed by Executor · Ask your agent to review before installing
          </span>
        )}
      </div>
      <RegistryQuery
        result={source}
        pending={
          <section className="mt-6" aria-label="About this app">
            <PublishedReadmeLoading />
          </section>
        }
      >
        {(snapshot) => <PublishedReadme files={snapshot.files} />}
      </RegistryQuery>
    </>
  );
}

function PublishedReadme({ files }: { readonly files: typeof PublicationSnapshot.Type.files }) {
  const readme = files.find((item) => /^readme\.md$/iu.test(item.path) && "content" in item);
  if (readme === undefined || !("content" in readme) || readme.content.trim() === "") return null;
  return (
    <section className="mt-6 text-sm leading-7 text-ink-2" aria-label="About this app">
      <div className="max-w-3xl space-y-4 [&_a]:break-words [&_a]:underline [&_a]:decoration-rule-strong [&_a]:underline-offset-2 [&_a:hover]:text-ink [&_blockquote]:border-l-2 [&_blockquote]:border-rule-strong [&_blockquote]:pl-4 [&_blockquote]:text-ink-2 [&_code]:rounded [&_code]:bg-surface-2 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em] [&_code]:text-ink [&_h2]:pt-3 [&_h2]:text-base [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-ink [&_h3]:pt-2 [&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-ink [&_h4]:pt-1 [&_h4]:text-sm [&_h4]:font-medium [&_h4]:text-ink [&_hr]:border-rule [&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-5 [&_strong]:font-medium [&_strong]:text-ink [&_table]:w-full [&_table]:border-collapse [&_table]:text-left [&_table]:text-xs [&_td]:border-b [&_td]:border-rule [&_td]:px-2 [&_td]:py-1.5 [&_th]:border-b [&_th]:border-rule [&_th]:px-2 [&_th]:py-1.5 [&_th]:font-medium [&_th]:text-ink [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
        <ReadmeMarkdown>{readme.content}</ReadmeMarkdown>
      </div>
    </section>
  );
}
