import type { ScheduleSettings } from "../contracts/schedules.ts";

export const scheduleToRun = (
  settings: ReadonlyArray<ScheduleSettings>,
  { name, actor }: { readonly name: string; readonly actor: string },
): ScheduleSettings | undefined => {
  const named = settings.filter((item) => item.name === name);
  return named.find((item) => item.actor === actor) ?? named.find((item) => item.actor === null);
};
