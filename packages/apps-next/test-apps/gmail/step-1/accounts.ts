import { Accounts } from "apps";
import { Gmail } from "./google.ts";

export const accounts = Accounts.declare({ user: { gmail: Gmail } });
