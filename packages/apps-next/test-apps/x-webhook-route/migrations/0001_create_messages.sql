CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  text TEXT NOT NULL
);
