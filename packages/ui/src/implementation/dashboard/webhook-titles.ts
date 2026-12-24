import type { WebhookSourceSummary } from "@executor-js/sdk";

export const titledSources = (sources: readonly WebhookSourceSummary[]) => {
  const displayed = (text: string) => text.trim().replace(/[ \t\r\n]+/g, " ");
  const counts = new Map<string, number>();
  const named = sources.map((source) => {
    const label = displayed(source.label) || "Unnamed account";
    const provider = displayed(source.providerName ?? "");
    const name = provider === "" || label === provider ? label : `${label} (${provider})`;
    const title = `Webhook configuration for ${name}`;
    counts.set(title, (counts.get(title) ?? 0) + 1);
    return { source, title };
  });
  return named.map(({ source, title }) => ({
    source,
    title: counts.get(title) === 1 ? title : `${title} · ${source.account}`,
  }));
};
