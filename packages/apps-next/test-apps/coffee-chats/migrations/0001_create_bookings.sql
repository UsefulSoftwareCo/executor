CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  start_at INTEGER NOT NULL UNIQUE,
  end_at INTEGER NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  topic TEXT NOT NULL,
  event_id TEXT,
  execution_id TEXT,
  status TEXT NOT NULL,
  confirmed_at INTEGER,
  reminded_at INTEGER,
  created_at INTEGER NOT NULL
);
