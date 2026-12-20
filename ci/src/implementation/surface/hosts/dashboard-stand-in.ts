const server = {
  fetch: () =>
    new Response("<!doctype html><title>Dashboard stand-in</title>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
};
export default server;
