import { Accounts } from "apps";
import { Gmail, GoogleCalendar } from "./google.ts";

export const accounts = Accounts.declare({ app: { calendar: GoogleCalendar, gmail: Gmail } });
