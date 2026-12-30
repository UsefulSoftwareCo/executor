CREATE TABLE members (
  owner_id TEXT PRIMARY KEY,
  x_user_id TEXT NOT NULL,
  username TEXT,
  primed_at INTEGER
);

CREATE INDEX members_by_x_user ON members (x_user_id);

CREATE TABLE conversations (
  owner_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  participant_id TEXT,
  last_event_id TEXT NOT NULL,
  last_text TEXT,
  last_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, conversation_id)
);

CREATE TABLE dm_events (
  owner_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  sender_id TEXT,
  text TEXT,
  created_at TEXT NOT NULL,
  media_keys TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (owner_id, event_id)
);

CREATE INDEX dm_events_by_conversation ON dm_events (owner_id, conversation_id, created_at);

CREATE TABLE media (
  owner_id TEXT NOT NULL,
  media_key TEXT NOT NULL,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL,
  source_url TEXT,
  content_type TEXT,
  size INTEGER,
  stored_at INTEGER,
  PRIMARY KEY (owner_id, media_key)
);

CREATE TABLE backfill_pages (
  owner_id TEXT NOT NULL,
  page INTEGER NOT NULL,
  request_token TEXT,
  next_token TEXT,
  events INTEGER NOT NULL,
  rate_remaining INTEGER,
  rate_reset_at INTEGER,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, page)
);

CREATE TABLE backfill_runs (
  owner_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  execution_id TEXT NOT NULL,
  state TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, generation)
);
