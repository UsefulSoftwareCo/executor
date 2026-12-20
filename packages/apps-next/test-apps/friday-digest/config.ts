import { Accounts, Settings } from "apps";
import { DateTime, Effect } from "effect";
import { GitHub, OpenAI, Slack } from "./providers.ts";

export const accounts = Accounts.declare({
  user: { github: GitHub },
  app: { slack: Slack, openai: OpenAI },
});

const timeOfDay = /^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/u;

export const settings = Settings.declare({
  POST_AT: Settings.text("When to post, in each member's time zone (HH:MM:SS)", {
    default: "17:00:00",
  }),
  DEFAULT_TIME_ZONE: Settings.text("The organisation's time zone, for members who set none", {
    default: "UTC",
  }),
  SLACK_CHANNEL: Settings.text("Slack channel to post to", { default: "#shipped" }),
  GITHUB_API_URL: Settings.text("GitHub API address", { default: "https://api.github.com" }),
  SLACK_API_URL: Settings.text("Slack API address", { default: "https://slack.com/api" }),
  OPENAI_API_URL: Settings.text("OpenAI API address", { default: "https://api.openai.com/v1" }),
});

export const postAt = Effect.map(settings.POST_AT, (value) => {
  const match = timeOfDay.exec(value);
  return match === null
    ? { hour: 17, minute: 0, second: 0 }
    : { hour: Number(match[1]), minute: Number(match[2]), second: Number(match[3]) };
});

export const isTimeZone = (zone: string) => DateTime.zoneMakeNamed(zone)._tag === "Some";
