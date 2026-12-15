-- Semantic search: which bookmarks are in the Vectorize index, embedded with which
-- model from which text (content_hash = sha256 of model + text). Lets the "embed"
-- maintenance job re-embed only what changed, and rebuild the index from D1.
-- The vectors themselves live in Vectorize (src/search/semantic.ts).

CREATE TABLE bookmark_embeddings (
  bookmark_id TEXT PRIMARY KEY REFERENCES bookmarks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  model TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedded_at INTEGER NOT NULL
);

CREATE INDEX bookmark_embeddings_user ON bookmark_embeddings (user_id);
