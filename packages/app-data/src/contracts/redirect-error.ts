const refusal =
  'The service redirected this request. It was not followed, because the app asked for redirect: "error".';

// external: workerd refuses redirect: "error" in fetch and Request, so the host gives it to an
// app's isolate, before the app's own modules load. A redirect answer ends the request. So does an
// answer for which networkRefusedRedirect, an expression for a function, returns true.
export const redirectErrorSource = (networkRefusedRedirect = "() => false") => `{
  const { apply, construct, defineProperty, get, getOwnPropertyDescriptor, getPrototypeOf } = Reflect;
  const accessor = (type, name) => {
    for (let scope = type.prototype; ; scope = getPrototypeOf(scope)) {
      const own = getOwnPropertyDescriptor(scope, name);
      if (own !== undefined) return own.get;
    }
  };
  const replace = (scope, name, value) =>
    defineProperty(scope, name, { ...getOwnPropertyDescriptor(scope, name), value });
  const status = accessor(Response, "status"), body = accessor(Response, "body"), method = accessor(Request, "method");
  const cancel = ReadableStream.prototype.cancel, clone = Request.prototype.clone;
  const platformFetch = globalThis.fetch, PlatformRequest = Request, Rejection = TypeError;
  const networkRefused = ${networkRefusedRedirect};
  const refusing = new WeakSet(), known = WeakSet.prototype.has, remember = WeakSet.prototype.add;
  const refuses = (request) => typeof request === "object" && request !== null && apply(known, refusing, [request]);
  const marked = (request) => {
    apply(remember, refusing, [request]);
    return defineProperty(request, "redirect", { value: "error", configurable: true }), request;
  };
  const isRequest = (value) => {
    try {
      apply(method, value, []);
      return true;
    } catch {
      return false;
    }
  };
  const watched = (input, init) => {
    if (typeof init !== "object" || init === null) return { init, refused: refuses(input) };
    if (isRequest(init)) return { init, refused: refuses(init) };
    const sending = { refused: refuses(input) };
    sending.init = new Proxy({}, {
      get: (_, name) => {
        const value = get(init, name);
        if (name !== "redirect") return value;
        sending.refused = value === undefined ? refuses(input) : value === "error";
        return sending.refused ? "manual" : value;
      },
    });
    return sending;
  };
  const StrictRequest = new Proxy(PlatformRequest, {
    construct: (target, given, type) => {
      const sending = watched(given[0], given[1]);
      const sent = sending.init === given[1] ? given : [given[0], sending.init];
      const request = construct(target, sent, type === StrictRequest ? target : type);
      return sending.refused ? marked(request) : request;
    },
  });
  const refused = async (answer) => {
    const response = await answer;
    const code = apply(status, response, []);
    if (code !== 301 && code !== 302 && code !== 303 && code !== 307 && code !== 308 && !networkRefused(response)) return response;
    const unread = apply(body, response, []);
    if (unread !== null) await apply(cancel, unread, []);
    throw new Rejection(${JSON.stringify(refusal)});
  };
  const { fetch } = { fetch(...given) {
    const sending = watched(given[0], given[1]);
    const sent = sending.init === given[1] ? given : [given[0], sending.init];
    const answer = apply(platformFetch, this, sent);
    return sending.refused ? refused(answer) : answer;
  } };
  replace(PlatformRequest.prototype, "constructor", StrictRequest);
  replace(PlatformRequest.prototype, "clone", { clone() {
    const copy = apply(clone, this, []);
    return refuses(this) ? marked(copy) : copy;
  } }.clone);
  for (const [name, value] of [["fetch", fetch], ["Request", StrictRequest]])
    for (let scope = globalThis; scope !== null; scope = getPrototypeOf(scope))
      if (getOwnPropertyDescriptor(scope, name) !== undefined) replace(scope, name, value);
}`;
