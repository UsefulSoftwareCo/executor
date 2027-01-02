import type { UpstreamError } from "apps/contracts";

/** How much of an organization's daily YouTube units are used, and what the refused call needs. */
export interface YouTubeShareUsedUp {
  readonly used: number;
  readonly share: number;
  readonly needs: number;
}

/** The error code of a YouTube request that Executor Cloud did not send because the share is used up. */
export const youTubeShareCode = "executor_youtube_share_used_up";

const units = (count: number) => String(count).replace(/\B(?=(?:\d{3})+$)/gu, ",");

export const youTubeShareText = ({ used, share, needs }: YouTubeShareUsedUp) =>
  `Daily YouTube share used up. This organization has used ${units(used)} of its ${units(share)} YouTube units for today on Executor's shared Google sign-in, and this call needs ${units(needs)}. It was not sent to YouTube. The share starts again at midnight Pacific time. To go on today, use your own Google client: on the app's Accounts tab, open the YouTube account's menu and choose Reconnect, then Advanced, OAuth client, Enter client details.`;

const numbers = /used ([\d,]+) of its ([\d,]+) YouTube .* needs ([\d,]+)\. It/u;

/**
 * The text of a used-up share, when that is what a service error says. Any service can send the
 * code, so only the exact text counts: nothing else is ever shown as Executor's own words.
 */
export const statedYouTubeShare = (upstream: UpstreamError | undefined): string | undefined => {
  if (upstream?.code !== youTubeShareCode || upstream.message === undefined) return undefined;
  const [, used, share, needs] = (numbers.exec(upstream.message) ?? []).map((part) =>
    Number(part.replaceAll(",", "")),
  );
  if (used === undefined || share === undefined || needs === undefined) return undefined;
  const text = youTubeShareText({ used, share, needs });
  return text === upstream.message ? text : undefined;
};
