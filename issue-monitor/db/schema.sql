-- Every feed item or post the collectors have looked at, so a re-run never refetches or re-saves it.
CREATE TABLE IF NOT EXISTS collected (
  item_id   TEXT PRIMARY KEY,           -- feed guid / link, or x:<post id>
  source    TEXT NOT NULL,              -- feed or query name
  title     TEXT,
  saved     INTEGER NOT NULL,           -- 1 = written to the inbox, 0 = skipped
  reason    TEXT,                       -- why it was skipped (no watchlist match, too old)
  seen_at   TEXT NOT NULL
);

-- Attributed facts, one row per (watchlist, source document, subject, kind, actor).
-- Append-only: triggers below refuse UPDATE and DELETE. A wrong row is voided, never edited.
CREATE TABLE IF NOT EXISTS facts (
  id             INTEGER PRIMARY KEY,
  watchlist_id   TEXT NOT NULL,
  source_url     TEXT NOT NULL,
  source_kind    TEXT NOT NULL,         -- rss | youtube | x | file
  source_channel TEXT,                  -- outlet, channel or @handle
  source_title   TEXT,
  as_of          TEXT NOT NULL,         -- when the source was published (else when it was saved)
  subject        TEXT NOT NULL,         -- the watchlist's name for the entity when it resolves, else as written
  subject_raw    TEXT NOT NULL,         -- as the extractor wrote it
  kind           TEXT NOT NULL,         -- see KINDS in src/extract.ts
  actor          TEXT,                  -- who did or said it, when that is not the subject
  tone           TEXT,                  -- supportive | critical | neutral: the actor's stance toward the subject
  detail         TEXT NOT NULL,         -- one-sentence paraphrase
  quote          TEXT,                  -- verbatim quote; kept only when it is found in the source text
  event_date     TEXT,                  -- YYYY-MM-DD the thing happened or is scheduled for, when stated
  confidence     REAL NOT NULL,         -- 1.0 on the record / official; 0.5 reported; 0.2 rumor
  timestamp_sec  INTEGER,               -- second in the video, for transcripts
  extracted_at   TEXT NOT NULL,
  model          TEXT NOT NULL          -- model id, or 'manual' for hand-written imports
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_facts ON facts(watchlist_id, source_url, subject, kind, COALESCE(actor, ''));
CREATE INDEX IF NOT EXISTS idx_facts_watchlist ON facts(watchlist_id, as_of);

CREATE TRIGGER IF NOT EXISTS facts_no_update BEFORE UPDATE ON facts BEGIN SELECT RAISE(ABORT, 'facts is append-only'); END;
CREATE TRIGGER IF NOT EXISTS facts_no_delete BEFORE DELETE ON facts BEGIN SELECT RAISE(ABORT, 'facts is append-only'); END;

-- A voided fact stays in the log but is left out of digests.
CREATE TABLE IF NOT EXISTS fact_voids (
  fact_id   INTEGER PRIMARY KEY REFERENCES facts(id),
  reason    TEXT NOT NULL,
  voided_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS fact_voids_no_update BEFORE UPDATE ON fact_voids BEGIN SELECT RAISE(ABORT, 'fact_voids is append-only'); END;
CREATE TRIGGER IF NOT EXISTS fact_voids_no_delete BEFORE DELETE ON fact_voids BEGIN SELECT RAISE(ABORT, 'fact_voids is append-only'); END;

-- One row per (watchlist, document) already extracted, so re-runs skip it unless the file changed.
CREATE TABLE IF NOT EXISTS fact_runs (
  watchlist_id TEXT NOT NULL,
  source_url   TEXT NOT NULL,
  file         TEXT NOT NULL,
  sha1         TEXT NOT NULL,
  windows      INTEGER NOT NULL,
  facts        INTEGER NOT NULL,
  processed_at TEXT NOT NULL,
  model        TEXT NOT NULL,
  PRIMARY KEY (watchlist_id, source_url)
);
