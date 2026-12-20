CREATE TABLE mailboxes (
  account_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT,
  watched INTEGER NOT NULL
);

CREATE INDEX mailboxes_by_email ON mailboxes (email);

CREATE TABLE pushes (
  message_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  email TEXT NOT NULL,
  at INTEGER NOT NULL
);
