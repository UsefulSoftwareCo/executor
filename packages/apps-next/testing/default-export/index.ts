/**
 * A fixture: an app written in the shape the platform no longer reads, its Layer as the module's
 * default export and no `app`. It must start as a failure that names what to write.
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export default HttpRouter.add("GET", "/hello", Effect.succeed(HttpServerResponse.text("hello")));
