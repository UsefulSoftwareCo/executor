import { JSDOM } from "jsdom";
import { reactBuildKey } from "./split-views-build.ts";

// external: React picks its build from NODE_ENV, and react-dom/client whether it runs in a
// browser, when each is first evaluated, so both must be set before anything imports them. The
// dashboards ship React's production build, whose hydration this reproduces.
process.env.NODE_ENV =
  Reflect.get(globalThis, reactBuildKey) === "development" ? "development" : "production";
const { window } = new JSDOM("<!doctype html><html><head></head><body></body></html>");
Object.assign(globalThis, { window, document: window.document });
