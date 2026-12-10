-- Several statements in one file: run as one script, in the migration's transaction.
CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, data BLOB, amount REAL);
CREATE TABLE steps (id INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, step TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX steps_run ON steps (run);
