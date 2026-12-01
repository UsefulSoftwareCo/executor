/** Version 2: the workflow and the scheduled job of version 1 are gone. */
import { Layer } from "effect";
import { Runs } from "../shared.ts";

export const app = Layer.mergeAll(Runs);
