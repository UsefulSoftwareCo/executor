const thisComputer = "127.0.0.1,localhost,::1";

export const reachThisComputerDirectly = () => {
  if (process.versions["bun"] === undefined) return;
  const send = globalThis.fetch;
  globalThis.fetch = Object.assign((...request: Parameters<typeof fetch>) => {
    const { env } = process;
    const own = env["no_proxy"];
    const direct = [own, env["NO_PROXY"]].find((list) => list && !/^(?:""|'')$/u.test(list));
    // external: Bun reads no_proxy, then NO_PROXY, when fetch is called, takes "" and '' for empty, and
    // applies the list to each redirect. An entry "*" covers every address. Commands inherit the person's value.
    if (direct?.split(/[, \t\r\n]+/u).includes("*")) return send(...request);
    env["no_proxy"] = direct ? `${direct},${thisComputer}` : thisComputer;
    try {
      return send(...request);
    } finally {
      if (own === undefined) delete env["no_proxy"];
      else env["no_proxy"] = own;
    }
  }, send);
};
