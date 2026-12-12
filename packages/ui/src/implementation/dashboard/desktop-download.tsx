import { useEffect, useState, type ReactNode } from "react";
import {
  assetUrl,
  type DesktopDownloadOs,
  type DesktopDownloadTarget,
  type DesktopReleaseSource,
  detectDesktopOs,
  fetchNewestRelease,
} from "../../contracts/desktop-download.ts";
import { cn } from "../lib/utils.ts";

export const dashboardDownloadButton =
  "inline-flex items-center justify-center gap-[0.4rem] rounded-[8px] border border-border bg-background px-[1.25rem] py-[0.7rem] text-[14.5px] font-medium tracking-[-0.005em] text-foreground transition-[background,border-color] hover:border-muted-foreground hover:bg-accent";
export function DesktopDownload({
  targets,
  fallback,
  source,
  className,
  buttonClassName = dashboardDownloadButton,
  otherClassName,
  otherListClassName,
  renderOther,
}: {
  readonly targets: ReadonlyArray<DesktopDownloadTarget>;
  readonly fallback: string;
  readonly source?: DesktopReleaseSource;
  readonly className?: string;
  readonly buttonClassName?: string;
  readonly otherClassName?: string;
  readonly otherListClassName?: string;
  readonly renderOther?: (
    others: ReadonlyArray<{
      readonly os: DesktopDownloadOs;
      readonly label: string;
      readonly href: string;
    }>,
  ) => ReactNode;
}) {
  const [links, setLinks] = useState<Readonly<Record<string, string>>>({});
  const [detected, setDetected] = useState<DesktopDownloadOs | null>(null);
  useEffect(() => {
    let current = true;
    void detectDesktopOs().then((os) => {
      if (current && targets.some((target) => target.os === os)) setDetected(os);
    });
    if (source !== undefined)
      void fetchNewestRelease(source)
        .catch(() => null)
        .then((release) => {
          if (!current || release === null) return;
          setLinks(
            Object.fromEntries(
              targets.flatMap((target) => {
                const url = assetUrl(release, target.asset);
                return url === null ? [] : [[target.asset, url] as const];
              }),
            ),
          );
        });
    return () => {
      current = false;
    };
  }, [source, targets]);
  const others = detected === null ? [] : targets.filter((target) => target.os !== detected);
  return (
    <span
      className={cn("inline-flex flex-wrap items-center gap-[0.5rem_0.75rem]", className)}
      data-download
      data-releases-api={source?.releasesApi}
      data-tag-prefix={source?.tagPrefix}
      data-stable-only={source === undefined ? undefined : String(source.stableOnly)}
    >
      {targets.map((target) => {
        const hidden = detected !== null && target.os !== detected;
        return (
          <a
            key={target.os}
            data-os={target.os}
            data-asset={target.asset}
            href={links[target.asset] ?? fallback}
            className={cn(buttonClassName, hidden && "hidden")}
            inert={hidden}
          >
            {target.label}
          </a>
        );
      })}
      {renderOther === undefined ? (
        <details className={cn(otherClassName, detected === null && "hidden")} data-download-other>
          <summary>Other platforms ▾</summary>
          <div className={otherListClassName} data-download-other-list>
            {others.map((target) => (
              <a key={target.os} href={links[target.asset] ?? fallback}>
                {target.label}
              </a>
            ))}
          </div>
        </details>
      ) : (
        detected !== null &&
        renderOther(
          others.map((target) => ({
            os: target.os,
            label: target.label,
            href: links[target.asset] ?? fallback,
          })),
        )
      )}
    </span>
  );
}
