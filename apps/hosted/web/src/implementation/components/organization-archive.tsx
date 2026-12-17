import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { useState } from "react";
import { Button } from "@executor-js/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@executor-js/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@executor-js/ui/components/dialog";
import { useSettled } from "@executor-js/ui/hooks/settle";
import { archiveOrganizationAtom } from "../../contracts/organization.ts";
import { organizationError, useOrganization } from "./organization.tsx";

export function ArchiveOrganization() {
  const organization = useOrganization();
  const archived = organization.archived;
  const change = useSettled(
    useAtomSet(archiveOrganizationAtom(organization.organization), { mode: "promiseExit" }),
  );
  const state = useAtomValue(archiveOrganizationAtom(organization.organization));
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const disabledReason =
    organization.role === "owner"
      ? undefined
      : "Only an organization owner can archive or unarchive the organization.";
  const close = () => {
    setOpen(false);
    setError(undefined);
  };
  const submit = async (next: boolean) => {
    if (state.waiting) return;
    setError(undefined);
    const result = await change(next);
    if (Exit.isFailure(result)) {
      setError(organizationError(result.cause));
      return;
    }
    close();
  };
  return (
    <Card className="organization-setting gap-0 py-0">
      <CardHeader className="gap-1.5 px-4 pt-4 pb-3">
        <CardTitle>
          <h2>{archived ? "Unarchive organization" : "Archive organization"}</h2>
        </CardTitle>
        <CardDescription>
          {archived
            ? "This organization is archived. Agents cannot connect to it until it is unarchived."
            : "Archiving hides this organization from the organization menu and refuses every agent connection to it."}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4">
        {archived ? (
          <Button
            variant="outline"
            loading={state.waiting}
            disabledReason={disabledReason}
            onClick={() => void submit(false)}
          >
            Unarchive organization
          </Button>
        ) : (
          <Button variant="outline" disabledReason={disabledReason} onClick={() => setOpen(true)}>
            Archive organization
          </Button>
        )}
        {archived && error && (
          <p role="alert" className="auth-error mt-3 text-destructive text-[13px]">
            {error}
          </p>
        )}
      </CardContent>
      <CardFooter className="border-t bg-muted/30 px-4 py-3 text-[11px] text-muted-foreground">
        <p>Owners can unarchive an organization at any time.</p>
      </CardFooter>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !state.waiting) close();
        }}
      >
        <DialogContent>
          <DialogTitle>Archive {organization.name}?</DialogTitle>
          <DialogDescription>
            Agent connections to this organization stop working: MCP sign-ins, CLI logins, API keys
            and saved MCP connections are refused, and new ones cannot be created. Members can still
            open the dashboard. Unarchive the organization to restore access.
          </DialogDescription>
          {error && (
            <p className="auth-error text-destructive text-[13px]" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={state.waiting} onClick={close}>
              Cancel
            </Button>
            <Button variant="destructive" loading={state.waiting} onClick={() => void submit(true)}>
              Archive organization
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
