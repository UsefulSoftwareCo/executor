import { Effect } from "effect";

export type RememberedFormat = "apps-host" | "today";

export interface RememberedFormats {
  readonly get: (host: string) => RememberedFormat | undefined;
  readonly remember: (host: string, format: RememberedFormat) => void;
  readonly size: () => number;
  readonly reportOnce: (report: () => Effect.Effect<void>) => Effect.Effect<void>;
}

export const rememberedFormats = (
  limit: number,
  options: { readonly forMs?: number; readonly now?: () => number } = {},
): RememberedFormats => {
  const forMs = options.forMs ?? 30_000;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { readonly format: RememberedFormat; readonly at: number }>();
  let reported = false;
  return {
    get: (host) => {
      const entry = entries.get(host);
      if (entry === undefined) return undefined;
      entries.delete(host);
      if (now() - entry.at >= forMs) return undefined;
      entries.set(host, entry);
      return entry.format;
    },
    remember: (host, format) => {
      entries.delete(host);
      entries.set(host, { format, at: now() });
      while (entries.size > limit) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        entries.delete(oldest.value);
      }
    },
    size: () => entries.size,
    reportOnce: (report) =>
      Effect.suspend(() => {
        if (reported) return Effect.void;
        reported = true;
        return report();
      }),
  };
};
