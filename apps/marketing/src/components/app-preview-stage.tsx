import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const virtualWidth = 1024;
const virtualHeight = 640;
const narrowViewport = 760;
const revealDelayMs = 120;
const stallTimeoutMs = 15_000;

type StageStatus =
  | { readonly kind: "loading" }
  | { readonly kind: "ready" }
  | { readonly kind: "error"; readonly message: string };

function previewMessageType(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null || !("type" in data)) return undefined;
  return typeof data.type === "string" ? data.type : undefined;
}

export const previewStageSlotClassName =
  "relative h-[640px] w-full min-w-0 max-[759.98px]:h-auto max-[759.98px]:aspect-[16/10]";

export function PreviewStageLoader({
  status = { kind: "loading" },
  onRetry,
}: {
  readonly status?: StageStatus;
  readonly onRetry?: () => void;
}) {
  return (
    <div
      aria-live="polite"
      className={`absolute inset-0 z-[5] grid place-items-center overflow-hidden bg-[#0d0d10] transition-[opacity,visibility] duration-[240ms] ease-out ${
        status.kind === "ready" ? "pointer-events-none invisible opacity-0" : "opacity-100"
      }`}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(110deg,transparent_28%,rgba(255,255,255,0.03)_48%,rgba(255,255,255,0.05)_50%,rgba(255,255,255,0.03)_52%,transparent_72%)] bg-[length:240%_100%] bg-[position:115%_0] motion-safe:animate-[preview-sheen_2.1s_ease-in-out_infinite]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_45%,rgba(255,255,255,0.035),transparent_58%)]"
      />
      <div className="relative z-[1] inline-flex items-center gap-[9px] rounded-full border border-white/10 bg-[rgba(17,17,20,0.88)] px-3.5 py-2 text-[12.5px] text-[#a1a1aa] shadow-[0_12px_32px_rgba(0,0,0,0.4)] backdrop-blur-[10px]">
        {status.kind === "error" ? (
          <>
            <span>{status.message}</span>
            <button
              type="button"
              onClick={onRetry}
              className="ml-1 rounded-md border border-white/15 bg-white/[0.06] px-[9px] py-[3px] text-xs font-medium text-[#f4f4f5] transition-colors hover:bg-white/[0.12] focus-visible:outline-white"
            >
              Retry
            </button>
          </>
        ) : (
          <>
            <span
              aria-hidden
              className="size-3.5 shrink-0 rounded-full border-[1.5px] border-white/15 border-t-white/85 motion-safe:animate-[spin_0.75s_linear_infinite]"
            />
            <span>Loading preview…</span>
          </>
        )}
      </div>
    </div>
  );
}

export function PreviewStage({ src, title }: { readonly src: string; readonly title: string }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const revealTimer = useRef<number | null>(null);
  const revealFrame = useRef<number | null>(null);
  const stallTimer = useRef<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<StageStatus>({ kind: "loading" });
  const [expanded, setExpanded] = useState(false);
  const [scale, setScale] = useState<number | null>(null);

  const clearTimers = useCallback(() => {
    if (revealTimer.current !== null) window.clearTimeout(revealTimer.current);
    if (revealFrame.current !== null) window.cancelAnimationFrame(revealFrame.current);
    if (stallTimer.current !== null) window.clearTimeout(stallTimer.current);
    revealTimer.current = null;
    revealFrame.current = null;
    stallTimer.current = null;
  }, []);

  useEffect(() => {
    stallTimer.current = window.setTimeout(
      () => setStatus({ kind: "error", message: "Preview took too long to start" }),
      stallTimeoutMs,
    );
    const onMessage = (event: MessageEvent) => {
      const contentWindow = iframeRef.current?.contentWindow;
      if (contentWindow === null || contentWindow === undefined || event.source !== contentWindow)
        return;
      const type = previewMessageType(event.data);
      if (type === "apps-preview:ready") {
        clearTimers();
        revealTimer.current = window.setTimeout(() => {
          revealFrame.current = window.requestAnimationFrame(() => setStatus({ kind: "ready" }));
        }, revealDelayMs);
      } else if (type === "apps-preview:error") {
        clearTimers();
        setStatus({ kind: "error", message: "Preview couldn't load" });
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimers();
    };
  }, [attempt, clearTimers]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const sync = () => {
      const width = frame.clientWidth;
      setScale(
        !expanded && window.innerWidth < narrowViewport && width > 0 ? width / virtualWidth : null,
      );
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(frame);
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.documentElement.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [expanded]);

  const ready = status.kind === "ready";

  return (
    <div className={previewStageSlotClassName}>
      {expanded && (
        <div
          aria-hidden
          onClick={() => setExpanded(false)}
          className="fixed inset-0 z-50 bg-black/[0.78] backdrop-blur-[4px]"
        />
      )}
      <div
        ref={frameRef}
        role={expanded ? "dialog" : undefined}
        aria-modal={expanded ? true : undefined}
        aria-label={expanded ? `${title} interactive preview` : undefined}
        aria-busy={!ready}
        className={`group/stage overflow-hidden border bg-[#0d0d10] [overflow:clip] ${
          expanded
            ? "fixed inset-[18px] z-[60] rounded-2xl border-white/[0.17] shadow-[0_24px_80px_rgba(0,0,0,0.8)] [contain:layout_paint] max-[759.98px]:inset-2"
            : "absolute inset-0 rounded-2xl border-rule transition-colors duration-150 [contain:layout_paint_size] hover:border-rule-strong max-sm:rounded-xl"
        }`}
      >
        <PreviewStageLoader
          status={status}
          onRetry={() => {
            setStatus({ kind: "loading" });
            setAttempt((value) => value + 1);
          }}
        />
        <iframe
          key={attempt}
          ref={iframeRef}
          src={src}
          title={`${title} interactive preview`}
          sandbox="allow-scripts allow-forms"
          className={`absolute left-0 top-0 block origin-top-left border-0 bg-[#0d0d10] transition-opacity duration-[220ms] ease-out ${
            ready ? "opacity-100" : "opacity-0"
          }`}
          style={
            scale === null
              ? { width: "100%", height: "100%" }
              : {
                  width: virtualWidth,
                  height: virtualHeight,
                  transform: `scale(${scale})`,
                }
          }
        />
        <div
          className={`absolute bottom-2.5 right-[116px] z-10 flex items-center gap-1.5 transition-opacity duration-150 ${
            expanded ? "" : "max-[759.98px]:right-12"
          } ${
            !ready
              ? "pointer-events-none opacity-0"
              : expanded
                ? "opacity-100"
                : "pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/stage:pointer-events-auto group-hover/stage:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
          }`}
        >
          <button
            type="button"
            tabIndex={ready ? 0 : -1}
            onClick={() => setExpanded((value) => !value)}
            className="rounded-[7px] border border-white/[0.14] bg-[rgba(12,12,14,0.82)] px-[9px] py-[5px] text-[11.5px] font-medium text-[#a1a1aa] backdrop-blur-[8px] transition-colors hover:bg-[rgba(24,24,28,0.95)] hover:text-[#f4f4f5] focus-visible:outline-white"
          >
            {expanded ? "Exit fullscreen" : "Expand"}
          </button>
        </div>
      </div>
    </div>
  );
}
