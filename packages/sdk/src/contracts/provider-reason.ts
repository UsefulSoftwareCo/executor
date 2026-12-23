import type { ProviderError } from "apps/contracts";

const statedRateLimits = [
  /^(?:user[ -])?rate limit exceeded\b/iu,
  /^quota exceeded for quota metric\b.*\bper (?:second|minute)\b/iu,
  /^api rate limit exceeded\b/iu,
  /^you have exceeded a secondary rate limit\b/iu,
];

/**
 * Why the service failed, by what it stated. Google and GitHub document rate limits they answer with
 * 403 and one of these messages, which a status alone cannot tell from a refusal.
 */
export const providerReason = ({ reason, status, upstream }: ProviderError) => {
  const stated = upstream?.message?.trim();
  return reason === "rejected" &&
    status === 403 &&
    stated !== undefined &&
    statedRateLimits.some((message) => message.test(stated))
    ? "rate_limited"
    : reason;
};
