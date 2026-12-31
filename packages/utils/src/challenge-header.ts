export const maxChallengeCharacters = 8 * 1024;

const challengeHeader = "www-authenticate";

const connectionOf = (response: Response): unknown =>
  "webSocket" in response ? response.webSocket : undefined;

export const withBoundedChallenge = (
  response: Response,
  omitted?: (characters: number) => void,
): Response => {
  const characters = response.headers.get(challengeHeader)?.length ?? 0;
  if (characters <= maxChallengeCharacters) return response;
  omitted?.(characters);
  const headers = new Headers(response.headers);
  headers.delete(challengeHeader);
  const kept = { status: response.status, statusText: response.statusText, headers };
  if (response.status !== 101) return new Response(response.body, kept);
  const webSocket = connectionOf(response);
  if (!webSocket) return new Response(null, { status: 502 });
  const upgraded: ResponseInit & { readonly webSocket: unknown } = { ...kept, webSocket };
  return new Response(null, upgraded);
};
