-- Two tables, a seed row whose text holds a semicolon, and a trigger whose body has two statements.
CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);
CREATE TABLE note_log (note_id INTEGER NOT NULL, event TEXT NOT NULL);
INSERT INTO notes (text) VALUES ('first; with a semicolon');
CREATE TRIGGER note_added AFTER INSERT ON notes
BEGIN
  INSERT INTO note_log (note_id, event) VALUES (new.id, 'added');
  INSERT INTO note_log (note_id, event) VALUES (new.id, 'counted');
END;
/* A last statement after a block comment; */
CREATE INDEX note_log_note ON note_log (note_id);
