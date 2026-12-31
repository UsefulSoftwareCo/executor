/** A browser opening the address itself, as opposed to a script or an API client asking for data. */
export const isNavigation = (request: {
  readonly headers: Readonly<Record<string, string | undefined>>;
}) => {
  const mode = request.headers["sec-fetch-mode"];
  if (mode !== undefined) return mode === "navigate";
  return request.headers.accept?.includes("text/html") === true;
};
