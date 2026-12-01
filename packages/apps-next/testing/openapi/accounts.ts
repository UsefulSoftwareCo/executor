import { Accounts, Provider } from "apps";

const apiHost = new URL(process.env.OPENAPI_API ?? "http://127.0.0.1").host;
const declaredHosts = (process.env.OPENAPI_DECLARED ?? "")
  .split(",")
  .filter((url: string) => url !== "")
  .map((url: string) => new URL(url).host);

export const accounts = Accounts.declare({
  user: {
    shop: Provider.oauth2({
      name: "Shop",
      authorizationUrl: "https://shop.example.test/authorize",
      tokenUrl: "https://shop.example.test/token",
      hosts: [apiHost, ...declaredHosts],
    }),
  },
});
