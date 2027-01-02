import { createFileRoute } from "@tanstack/react-router";
import { parseAccountSearch } from "@executor-js/hosted-web/contracts/navigation";
import { ProfilePending } from "@executor-js/hosted-web/account";
import { ProfilePage } from "@executor-js/hosted-web/pages/profile";
import { DeleteUser } from "../components/delete-user.tsx";
import { HeldOrganizations } from "../components/held-organizations.tsx";
import { EmailSetting } from "../components/email-setting.tsx";

export const Route = createFileRoute("/account/profile")({
  validateSearch: parseAccountSearch,
  pendingComponent: ProfilePending,
  component: () => (
    <ProfilePage
      email={(current) => <EmailSetting current={current} />}
      footer={({ email }) => (
        <>
          <HeldOrganizations />
          <DeleteUser key={email} email={email} />
        </>
      )}
    />
  ),
});
