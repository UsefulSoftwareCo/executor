import { Context } from "effect";
import type { CurrentOrganizationAccess } from "./organization.ts";

export class CurrentOrganization extends Context.Service<
  CurrentOrganization,
  CurrentOrganizationAccess
>()("hosted/CurrentOrganization") {}
