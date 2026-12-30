# Reactive storage

One Effect coordinator connects committed database writes to live query results.
The ORM adapter supplies table keys; query authors do not maintain dependency lists.

```ts
const reactive = yield * makeReactiveStore({ namespace: "executor" });

// ORM adapters record a table even when the query returns no rows.
const messages = reactive.read(["messages"], orm.findMany("messages", {}));

// Subscribe before evaluating; each subscriber gets an immediate full snapshot.
const snapshots = reactive.subscribe(messages);

// The wrapper surrounds the complete SQL transaction, including its commit.
yield *
  reactive.transaction(
    sql.withTransaction(
      Effect.interruptible(reactive.write(["messages"], orm.create("messages", message))),
    ),
  );
```

Each evaluation captures a fresh dependency set. Joins must include all related
tables in the adapter's read keys, even if no rows match. A change to an unrelated
table does not run the query. A commit overlapping a read triggers another read;
registration precedes the first read so setup cannot miss a notification.
Nested transaction collectors merge only on success. Notification after commit
is uninterruptible. Put `Effect.interruptible` around the SQL transaction body so
cancellation rolls it back; keep the commit and notification boundary masked.
Do not put network calls or unbounded work inside that boundary.

Streams use Effect Reactivity and close their registrations and query fibers on
disconnect. Slow consumers receive current snapshots rather than an accumulating
history of intermediate results. Reconnecting starts a new subscription and reads
current data; this is not replay from a previous revision.

## Runtime boundary

- Local and one Docker server share one coordinator per database.
- A revision belongs to that coordinator's lifetime. It is not a durable database
  sequence and cannot resume a stream after process restart.
- Separate coordinator instances do not notify each other, including instances
  with the same namespace label. Multiple servers need a commit journal/outbox
  and reliable cross-process wake-ups before using this implementation.
- This layer does not turn several reads into a database snapshot transaction.
  Use the database's transaction isolation when the query requires that guarantee.
- All writes must use the instrumented storage boundary. Raw SQL, migrations, and
  external writers do not become reactive automatically.

`SubscriptionDescriptor` contains a query name, JSON arguments, namespace and an
opaque caller reference. It is the serialization boundary for restoring a query.
It contains no executable closure, credential, or saved authorization decision.
The host must resolve the query name, parse its arguments, and recheck
authorization for each evaluation. The local stream implementation itself is
not hibernation-safe storage.

Native Effects retain read tracking through their Context. A Promise/runtime
boundary must explicitly capture and provide the invocation's Context when host
storage operations reenter Effect; starting a fresh runtime loses that tracking.
