export const checkSource = (url: string, map: Readonly<Record<string, string>> = {}) =>
  `(account) =>
    account.http.get(${JSON.stringify(url)}).pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap((response) => response.json),
      Effect.map((body: unknown) => {
        const at = (path: string) =>
          path.split(".").reduce<unknown>(
            (value, key) =>
              typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined,
            body,
          );
        const identity: Record<string, string> = {};
        for (const [field, path] of Object.entries(${JSON.stringify(map)})) {
          const value = at(path);
          if (typeof value === "string" || typeof value === "number") identity[field] = String(value);
        }
        return identity;
      }),
    )`;
