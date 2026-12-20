import * as Cloudflare from "alchemy/Cloudflare";
import { appPagesProps, appPagesRuntime } from "./app-ui.ts";

export class AppPagesApps extends Cloudflare.Worker<AppPagesApps, {}>()("AppPagesApps") {}

export default AppPagesApps.make(appPagesProps("app-pages-apps"), appPagesRuntime);
