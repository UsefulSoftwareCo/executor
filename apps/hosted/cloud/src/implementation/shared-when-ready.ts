// external: Cloudflare ties a promise to the request that made it, so requests share only what is ready.
export const sharedWhenReady = <A, B>(
  make: (input: B) => A,
  ready: (made: A) => Promise<unknown>,
) => {
  let shared: A | undefined;
  return async (input: B) => {
    if (shared === undefined) {
      const made = make(input);
      await ready(made);
      shared ??= made;
    }
    return shared;
  };
};
