/**
 * A fixture: a public path naming one value of a parameter route, which is refused at deploy.
 */
import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export const access = Access.declare({ public: ["/u/demo"] });

export const app = HttpRouter.add(
  "GET",
  "/u/:name",
  Effect.succeed(HttpServerResponse.text("profile")),
);
