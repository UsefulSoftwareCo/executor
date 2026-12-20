import { Layer } from "effect";
import { Mcp } from "./mcp.ts";
import { ProxyRoutes } from "./proxy.ts";
import { BodySizeRoute } from "./body-size.ts";
import { WebSocketRoutes } from "./websocket.ts";

export const app = Layer.mergeAll(Mcp, ProxyRoutes, WebSocketRoutes, BodySizeRoute);
