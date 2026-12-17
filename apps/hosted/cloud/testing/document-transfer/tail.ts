interface TraceItem {
  readonly entrypoint?: string | null;
  readonly outcome: string;
  readonly exceptions: ReadonlyArray<{ readonly message: string }>;
  readonly logs: ReadonlyArray<{ readonly message: ReadonlyArray<unknown> }>;
}

export default {
  tail: (events: ReadonlyArray<TraceItem>) => {
    for (const event of events)
      if (event.entrypoint === "Dashboard")
        console.log(
          `document-tail ${JSON.stringify({
            id: event.logs[0]?.message[0],
            outcome: event.outcome,
            exceptions: event.exceptions.map((exception) => exception.message),
          })}`,
        );
  },
};
