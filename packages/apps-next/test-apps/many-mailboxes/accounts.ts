import { Accounts, Provider } from "apps";
import { Gmail } from "./google.ts";

export const accounts = Accounts.declare({ user: { mail: Provider.many(Gmail) } });
