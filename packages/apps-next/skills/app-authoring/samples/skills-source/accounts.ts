import { Accounts } from "apps";
import { GitHub } from "apps/providers/github";

export const accounts = Accounts.declare({ app: { github: GitHub } });
