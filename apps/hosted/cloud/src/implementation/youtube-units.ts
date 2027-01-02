export interface YouTubeCost {
  // external: Google counts searches and video uploads apart from the daily units, each with a limit of its own.
  readonly kind: "units" | "searches" | "uploads";
  readonly cost: number;
}

const units = (cost: number): YouTubeCost => ({ kind: "units", cost });

// external: https://developers.google.com/youtube/v3/determine_quota_cost, read on January 1, 2027. Only what differs from 1 for reading and 50 for changing.
const listed: Readonly<Record<string, Readonly<Record<string, YouTubeCost>>>> = {
  search: { GET: { kind: "searches", cost: 1 } },
  videos: { POST: { kind: "uploads", cost: 1 } },
  captions: { GET: units(50), POST: units(400), PUT: units(450), DELETE: units(50) },
  "captions/*": { GET: units(200) },
  liveBroadcasts: { POST: units(1), PUT: units(1), DELETE: units(1) },
  "liveBroadcasts/bind": { POST: units(1) },
  "liveBroadcasts/cuepoint": { POST: units(1) },
  "liveBroadcasts/transition": { POST: units(1) },
  liveStreams: { POST: units(1), PUT: units(1), DELETE: units(1) },
  "liveChat/bans": { POST: units(200), DELETE: units(200) },
  "liveChat/messages": { GET: units(5), POST: units(20), DELETE: units(20) },
  "liveChat/messages/stream": { GET: units(5) },
  "liveChat/messages/transition": { POST: units(20) },
  "liveChat/moderators": { GET: units(50), POST: units(200), DELETE: units(200) },
};

const api = /^(?:\/(upload|resumable\/upload|batch))?\/youtube\/v3(?:\/(.*))?$/u;

const pathOf = (url: URL) => {
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {}
  return path.replace(/\/{2,}/gu, "/").replace(/\/$/u, "");
};

export const youTubeCost = (
  method: string,
  url: URL,
  headers: Headers,
): YouTubeCost | undefined => {
  if (!url.hostname.toLowerCase().endsWith(".googleapis.com")) return undefined;
  const found = api.exec(pathOf(url));
  if (found === null) return undefined;
  const [, prefix, resource = ""] = found;
  // external: Google counts an upload when it starts; the requests that carry its parts name the upload.
  if (prefix !== undefined && url.searchParams.has("upload_id")) return undefined;
  const sent = method.toUpperCase();
  const meant = (sent === "POST" && headers.get("x-http-method-override")?.toUpperCase()) || sent;
  const reads = meant === "GET" || meant === "HEAD" || meant === "OPTIONS";
  const costs =
    listed[resource] ?? (/^captions\/[^/]+$/u.test(resource) ? listed["captions/*"] : undefined);
  return costs?.[meant === "HEAD" ? "GET" : meant] ?? units(reads ? 1 : 50);
};

const pacificDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// external: Google's daily limits start again at midnight Pacific time.
export const pacificDay = (millis: number) => pacificDate.format(millis);
