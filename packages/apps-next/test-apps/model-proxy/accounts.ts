import { Accounts, Provider, Settings } from "apps";
import { upstream } from "./upstream.ts";

const OpenAiKey = Provider.apiKey({
  name: "OpenAI-compatible API",
  label: "API key",
  hosts: [new URL(upstream).host],
});

export const keyNames = ["openai_1", "openai_2", "openai_3"] as const;

export const accounts = Accounts.declare({
  app: { openai_1: OpenAiKey, openai_2: OpenAiKey, openai_3: OpenAiKey },
});

export const settings = Settings.declare({
  PROXY_KEY: Settings.secret("Proxy key", {
    description:
      "Callers present this key to use the proxy. Make one, paste it here, and give it to the clients.",
  }),
});
