import { reactBuildKey } from "./split-views-build.ts";

// external: StrictMode replays effects only in React's development build, which must be chosen
// before split-views-dom.ts sets NODE_ENV and before React is first evaluated.
Reflect.set(globalThis, reactBuildKey, "development");
