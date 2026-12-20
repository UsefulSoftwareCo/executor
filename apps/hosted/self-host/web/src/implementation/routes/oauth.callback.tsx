import { createFileRoute } from "@tanstack/react-router";
import { connectionReturnPath } from "@executor-js/hosted-web/contracts/apps-host";
import { OAuthCallbackPage } from "@executor-js/hosted-web/pages/oauth-callback";

export const Route = createFileRoute("/oauth/callback")({ component: SelfHostOAuthCallback });

function SelfHostOAuthCallback() {
  return <OAuthCallbackPage returnPath={connectionReturnPath} />;
}
