const relayFlags = new Set(["--host", "--profile", "--header-env"]);

export const onlyRelays = ([command, ...rest]: ReadonlyArray<string>): boolean => {
  if (command !== "mcp") return false;
  for (let index = 0; index < rest.length; index++) {
    const [flag = "", ...inline] = rest[index]!.split("=");
    if (!relayFlags.has(flag)) return false;
    const value = inline.length > 0 ? inline.join("=") : rest[++index];
    if (value === undefined || value.startsWith("-")) return false;
  }
  return true;
};
