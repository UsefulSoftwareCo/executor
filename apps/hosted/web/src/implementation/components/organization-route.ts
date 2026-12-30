import type {
  OrganizationAccess,
  OrganizationId,
  OrganizationReference,
} from "@executor-js/hosted-server/organization";
import { createContext, useContext } from "react";

export const OrganizationRouteContext = createContext<{
  readonly organization: OrganizationReference;
  readonly slug: string;
  readonly role: OrganizationAccess["role"] | undefined;
  readonly id: OrganizationId | undefined;
  readonly name: string | undefined;
  readonly unavailable: boolean;
  readonly released: boolean;
  readonly metadataFailed: boolean;
  readonly retry: () => void;
} | null>(null);
export function useOrganizationRoute() {
  const value = useContext(OrganizationRouteContext);
  if (value === null) throw new Error("Organization route context is missing");
  return value;
}
