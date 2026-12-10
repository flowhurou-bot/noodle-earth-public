CREATE TABLE bowl_total (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  bowls INTEGER NOT NULL DEFAULT 0 CHECK (bowls >= 0)
);
INSERT INTO bowl_total (singleton) VALUES (1);

CREATE TABLE bowl_events (
  event_id TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE bowl_quota (
  bucket INTEGER NOT NULL,
  subject TEXT NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (bucket, subject)
) WITHOUT ROWID;

CREATE TRIGGER count_completed_bowl AFTER INSERT ON bowl_events
BEGIN
  UPDATE bowl_total SET bowls = bowls + 1 WHERE singleton = 1;
END;
