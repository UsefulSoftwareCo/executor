import { Settings } from "apps";

export const settings = Settings.declare({
  OWNER_NAME: Settings.text("Your name, as people booking see it"),
  TIME_ZONE: Settings.text("Your time zone", { default: "UTC" }),
  WORKING_HOURS: Settings.text("Hours you take chats, in your time zone", {
    default: "09:00-17:00",
  }),
  SLOT_MINUTES: Settings.text("Length of a chat in minutes", { default: "30" }),
  DAYS_AHEAD: Settings.text("How many days ahead people can book", { default: "14" }),
  MIN_NOTICE: Settings.text("How soon before a chat it can still be booked", {
    default: "2 hours",
  }),
  REMINDER_LEAD: Settings.text("How long before a chat the reminder goes", { default: "1 day" }),
});
