# How often an idle MCP subscription carries a comment

Effect 4.2.1 writes a comment to every open subscription each 15 seconds. `effect@4.2.1.patch` adds
`subscriptionCommentEvery` to `McpServer.layerHttp`, with 15 seconds still the default.

A Cloudflare Durable Object gets 30 seconds of CPU, and only the work of a new request is exempt:
what the timers of already open connections use adds up until the object is reset. Executor's
session sent its own comment every 5 seconds beside Effect's. With 150 idle connections, a test
deployment was charged 14 ms of CPU a second, and sessions in production were reset after hours
without a request, with every connection on them. Executor now sends the comment from the Worker in
front of the session, and asks Effect for one every 10 minutes.

It cannot be turned off: workerd cancels a request whose event loop has nothing left to wait for as
hung, and the timer between two comments is what an idle subscription waits for.

App servers built on `McpServer` have no such Worker, so they keep the default.
