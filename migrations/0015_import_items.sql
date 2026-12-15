-- Browser bookmark import (import_jobs.kind = 'browser'): the items still to import,
-- uploaded by the dashboard in chunks after it parsed the export file. The job works
-- through them a few per queue run; status is the per-item checkpoint so a retry or
-- continuation never imports or tags twice:
--   pending → saved (bookmark row written, bookmark_id set) → done
--   or skipped (URL already saved) / failed (invalid URL)
-- Rows are deleted when the job finishes.

CREATE TABLE import_items (
  job_id TEXT NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  added_at INTEGER,
  folders TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'done', 'skipped', 'failed')),
  bookmark_id TEXT,
  error TEXT,
  PRIMARY KEY (job_id, seq)
);

CREATE INDEX import_items_status ON import_items (job_id, status, seq);

-- When a browser import was started (all chunks uploaded, job queued); NULL while uploading.
ALTER TABLE import_jobs ADD COLUMN started_at INTEGER;
