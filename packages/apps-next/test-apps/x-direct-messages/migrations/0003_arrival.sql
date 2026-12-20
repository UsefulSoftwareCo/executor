CREATE TABLE arrival (
  owner_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  reason TEXT,
  changed_at INTEGER NOT NULL,
  last_polled_at INTEGER,
  last_poll_error TEXT
);

CREATE INDEX arrival_by_mode ON arrival (mode);
