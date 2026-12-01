import * as Cloudflare from "alchemy/Cloudflare";

export class AppCards extends Cloudflare.Worker<AppCards, {}>()("AppCards") {}
