CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE notes_search USING fts5(text, content='notes', content_rowid='id');

CREATE TRIGGER notes_indexed AFTER INSERT ON notes BEGIN
  INSERT INTO notes_search (rowid, text) VALUES (new.id, new.text);
END;
