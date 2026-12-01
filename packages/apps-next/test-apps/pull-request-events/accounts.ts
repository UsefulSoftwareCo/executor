import { Accounts, Settings } from "apps";
import { GitHub } from "./providers.ts";

export const accounts = Accounts.declare({ user: { github: GitHub } });

export const settings = Settings.declare({
  GITHUB_API_URL: Settings.text("GitHub API address", { default: "https://api.github.com" }),
});
