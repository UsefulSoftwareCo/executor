export const toolCallLogIndexes = [
  {
    name: "hosted_tool_calls_status_started",
    table: "hosted_tool_calls",
    definition: "(organization_id, status, started_at desc) where status <> 'succeeded'",
  },
  {
    name: "hosted_tool_calls_app_started",
    table: "hosted_tool_calls",
    definition: "(organization_id, app_id, started_at desc)",
  },
] as const;
