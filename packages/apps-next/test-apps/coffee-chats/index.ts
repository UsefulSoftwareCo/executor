import { Layer } from "effect";
import { BookingLive } from "./booking.ts";
import { Mcp } from "./mcp.ts";
import { BookingPage } from "./public.ts";

export const app = Layer.mergeAll(Mcp, BookingPage, BookingLive);
