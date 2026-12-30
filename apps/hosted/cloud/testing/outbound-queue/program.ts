import { outboundGroupHeader } from "@executor-js/sdk/workerd";
import { answerBytes, programHeader } from "./service.ts";

interface Environment {
  readonly OUTBOUND: { fetch(url: string, init?: RequestInit): Promise<Response> };
  readonly SERVICE: { fetch(url: string, init?: RequestInit): Promise<Response> };
}

export interface ProgramSpec {
  readonly program: string;
  readonly upstream: string;
  readonly steps: ReadonlyArray<{
    readonly requests: number;
    readonly path: "slow" | "stuck" | "deaf" | "broken" | "unread";
    readonly cancelOnceReceived?: number;
  }>;
}

export type StepOutcome = Readonly<Record<string, number>>;

const outcomeOf = async (
  environment: Environment,
  spec: ProgramSpec,
  path: string,
  signal: AbortSignal,
) => {
  try {
    const response = await environment.OUTBOUND.fetch(`${spec.upstream}/${path}`, {
      headers: { [programHeader]: spec.program, [outboundGroupHeader]: spec.program },
      signal,
    });
    if (path === "unread") return "answered";
    const { length } = await response.text();
    if (!response.ok) return "failed";
    return length === answerBytes ? "answered" : "cut short";
  } catch (error) {
    if (signal.aborted) return "cancelled";
    return /hung/u.test(String(error)) ? "killed as hung" : "failed";
  }
};

const receivedBy = async (environment: Environment, spec: ProgramSpec) => {
  const response = await environment.SERVICE.fetch(`${spec.upstream}/received`, {
    headers: { [programHeader]: spec.program },
  });
  return Number(await response.text());
};

export default {
  async fetch(request: Request, environment: Environment): Promise<Response> {
    const spec = (await request.json()) as ProgramSpec;
    const steps: Array<StepOutcome> = [];
    for (const step of spec.steps) {
      const cancel = new AbortController();
      const before = await receivedBy(environment, spec);
      const running = Array.from({ length: step.requests }, () =>
        outcomeOf(environment, spec, step.path, cancel.signal),
      );
      if (step.cancelOnceReceived !== undefined) {
        while ((await receivedBy(environment, spec)) < before + step.cancelOnceReceived)
          await new Promise((resolve) => setTimeout(resolve, 50));
        cancel.abort();
      }
      const counted: Record<string, number> = {};
      for (const outcome of await Promise.all(running))
        counted[outcome] = (counted[outcome] ?? 0) + 1;
      steps.push(counted);
    }
    return Response.json(steps);
  },
};
