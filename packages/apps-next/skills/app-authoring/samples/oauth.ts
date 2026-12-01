import { Provider } from "apps";

// #region oauth-endpoints
// A service with no discovery and no dynamic registration: declare its endpoints. The client id
// and secret are not in the app: a person registers them with Executor (see the text).
export const Example = Provider.oauth2({
  name: "Example",
  authorizationUrl: "https://example.com/oauth2/authorize",
  tokenUrl: "https://api.example.com/oauth2/token",
  scopes: ["messages.read", "offline.access"],
  hosts: ["api.example.com"],
});
// #endregion oauth-endpoints
