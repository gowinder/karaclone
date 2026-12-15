// Semantic search (dashboard only): Workers AI embeddings + a Vectorize index.
//
// - D1 stays the source of truth. bookmark_embeddings records which bookmarks are in
//   the index, with which model and a hash of the embedded text, so the index can be
//   rebuilt or brought up to date at any time (the "embed" maintenance job).
// - Vectorize holds one vector per bookmark (id = bookmark id, metadata.userId for
//   per-user filtering). The index needs a metadata index on "userId", created before
//   any vectors are inserted (see CLAUDE.md for the setup commands).
// - Optional: with no VECTORIZE binding the feature reports itself unavailable and
//   everything else works as before.
// - The official clients are unaffected: clientConfig.search.semanticSearchEnabled
//   stays false and their procedures don't change.

export const EMBEDDING_MODEL = "@cf/baai/bge-m3"; // multilingual (tags are often Chinese)
export const EMBEDDING_DIMENSIONS = 1024; // must match the Vectorize index
/** Texts per Workers AI call. */
export const EMBED_BATCH = 20;
/** Characters of bookmark text sent for embedding (bge-m3 truncates past its token limit anyway). */
const MAX_TEXT_CHARS = 2000;

export type SemanticEnv = Pick<Env, "AI"> & { VECTORIZE?: Vectorize };

export function isSemanticSearchAvailable(env: { VECTORIZE?: Vectorize }): boolean {
  return !!env.VECTORIZE;
}

export interface IndexDoc {
  id: string;
  userId: string;
  text: string;
}

/** The text a bookmark is embedded from: what a person would describe it by. */
export function bookmarkEmbeddingText(bm: {
  title: string | null;
  url: string;
  description: string | null;
  summary: string | null;
  note: string | null;
  tags: string[];
}): string {
  const parts = [
    bm.title,
    bm.description,
    bm.summary,
    bm.note,
    bm.tags.length ? bm.tags.join(", ") : null,
    bm.url,
  ];
  return parts
    .filter((p): p is string => !!p && p.trim().length > 0)
    .map((p) => p.trim())
    .join("\n")
    .slice(0, MAX_TEXT_CHARS);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Embed up to EMBED_BATCH texts in one Workers AI call. */
export async function embedTexts(ai: Ai, texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const out = (await ai.run(EMBEDDING_MODEL, { text: texts, truncate_inputs: true })) as { data?: number[][] };
  const data = out.data;
  if (!Array.isArray(data) || data.length !== texts.length) {
    throw new Error(`EMBEDDING_BAD_RESPONSE: expected ${texts.length} vectors, got ${Array.isArray(data) ? data.length : "none"}`);
  }
  for (const v of data) {
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`EMBEDDING_BAD_DIMENSIONS: expected ${EMBEDDING_DIMENSIONS}, got ${Array.isArray(v) ? v.length : "none"}`);
    }
  }
  return data;
}

/** Index documents for a user's bookmarks (all of them, or just `ids`). */
export async function loadIndexDocs(db: D1Database, userId: string, ids?: string[]): Promise<IndexDoc[]> {
  if (ids && ids.length === 0) return [];
  const idFilter = ids ? ` AND b.id IN (${ids.map(() => "?").join(",")})` : "";
  const rows = await db
    .prepare(
      `SELECT b.id, b.user_id, b.title, b.canonical_url, b.note, b.summary, l.description,
              (SELECT group_concat(t.name, char(31)) FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id
                WHERE bt.bookmark_id = b.id) AS tag_names
       FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id
       WHERE b.user_id = ?${idFilter}
       ORDER BY b.created_at ASC, b.id ASC`,
    )
    .bind(userId, ...(ids ?? []))
    .all<{
      id: string;
      user_id: string;
      title: string | null;
      canonical_url: string;
      note: string | null;
      summary: string | null;
      description: string | null;
      tag_names: string | null;
    }>();
  return (rows.results ?? []).map((r) => ({
    id: r.id,
    userId: r.user_id,
    text: bookmarkEmbeddingText({
      title: r.title,
      url: r.canonical_url,
      description: r.description,
      summary: r.summary,
      note: r.note,
      tags: r.tag_names ? r.tag_names.split("\u001f").sort() : [],
    }),
  }));
}

export interface SyncResult {
  /** Newly embedded or re-embedded in this call. */
  embedded: number;
  /** Already up to date (same model and text). */
  upToDate: number;
  /** Still out of date because `maxEmbed` was reached. */
  remaining: number;
}

/**
 * Bring the index up to date for the given documents: embed the ones whose text (or
 * the model) changed since they were last indexed, at most `maxEmbed` per call.
 * Throws if Workers AI or Vectorize fails; progress made so far is kept (D1 rows are
 * written per batch), so a retry resumes where this left off.
 */
export async function syncEmbeddings(
  env: SemanticEnv,
  db: D1Database,
  docs: IndexDoc[],
  opts: { maxEmbed?: number } = {},
): Promise<SyncResult> {
  const vectorize = env.VECTORIZE;
  if (!vectorize || docs.length === 0) return { embedded: 0, upToDate: 0, remaining: 0 };

  const hashes = await Promise.all(docs.map((d) => sha256Hex(`${EMBEDDING_MODEL}\n${d.text}`)));
  const existing = new Map<string, string>();
  for (let i = 0; i < docs.length; i += 90) {
    const chunk = docs.slice(i, i + 90);
    const rows = await db
      .prepare(`SELECT bookmark_id, content_hash FROM bookmark_embeddings WHERE bookmark_id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk.map((d) => d.id))
      .all<{ bookmark_id: string; content_hash: string }>();
    for (const r of rows.results ?? []) existing.set(r.bookmark_id, r.content_hash);
  }

  const stale = docs.map((d, i) => ({ doc: d, hash: hashes[i]! })).filter((x) => existing.get(x.doc.id) !== x.hash);
  const upToDate = docs.length - stale.length;
  const todo = stale.slice(0, opts.maxEmbed ?? stale.length);

  let embedded = 0;
  for (let i = 0; i < todo.length; i += EMBED_BATCH) {
    const batch = todo.slice(i, i + EMBED_BATCH);
    const vectors = await embedTexts(env.AI, batch.map((x) => x.doc.text));
    await vectorize.upsert(
      batch.map((x, j) => ({ id: x.doc.id, values: vectors[j]!, metadata: { userId: x.doc.userId } })),
    );
    const now = Date.now();
    await db.batch(
      batch.map((x) =>
        db
          .prepare(
            `INSERT INTO bookmark_embeddings (bookmark_id, user_id, model, content_hash, embedded_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(bookmark_id) DO UPDATE SET model = excluded.model, content_hash = excluded.content_hash, embedded_at = excluded.embedded_at`,
          )
          .bind(x.doc.id, x.doc.userId, EMBEDDING_MODEL, x.hash, now),
      ),
    );
    embedded += batch.length;
  }
  return { embedded, upToDate, remaining: stale.length - todo.length };
}

/** Best-effort index update for one bookmark; never throws (search must not break saving). */
export async function indexBookmarkQuietly(env: SemanticEnv | undefined, db: D1Database, bookmarkId: string): Promise<void> {
  if (!env?.VECTORIZE) return;
  try {
    const owner = await db.prepare("SELECT user_id FROM bookmarks WHERE id = ?").bind(bookmarkId).first<{ user_id: string }>();
    if (!owner) return;
    await syncEmbeddings(env, db, await loadIndexDocs(db, owner.user_id, [bookmarkId]));
  } catch (err) {
    console.error(JSON.stringify({ event: "semantic_index_failed", bookmarkId, error: String(err).slice(0, 200) }));
  }
}

/** Best-effort removal from the index (D1 rows go with the bookmark). */
export async function removeFromIndexQuietly(env: { VECTORIZE?: Vectorize }, ids: string[]): Promise<void> {
  if (!env.VECTORIZE || ids.length === 0) return;
  try {
    await env.VECTORIZE.deleteByIds(ids);
  } catch (err) {
    console.error(JSON.stringify({ event: "semantic_delete_failed", ids, error: String(err).slice(0, 200) }));
  }
}

// Relevance cutoff. Vectorize always returns the topK nearest vectors, however weak, so
// without a cutoff every search lists every bookmark. Measured with bge-m3 on real
// bookmarks: relevant matches score ~0.42-0.67, unrelated ones ~0.23-0.44 (unrelated
// queries such as "car repair" top out ~0.36). A match is kept when it clears
// MIN_SCORE and is within RELATIVE_GAP of the best match.
export const MIN_SCORE = 0.4;
export const RELATIVE_GAP = 0.08;

export function filterRelevant<T extends { score: number }>(matches: T[]): T[] {
  if (matches.length === 0) return [];
  const best = Math.max(...matches.map((m) => m.score));
  return matches.filter((m) => m.score >= MIN_SCORE && m.score >= best - RELATIVE_GAP);
}

/**
 * Bookmark ids of one user whose text contains `query`, newest first.
 * Complements the vector search: exact words always match, and new bookmarks are
 * found during the minutes Vectorize takes to make fresh vectors queryable.
 * A query starting with a Latin letter or digit must match at the start of a word
 * ("bun" finds "buns", but "ai" does not find "kitchenaid"); other scripts such as
 * Chinese, which has no spaces between words, match anywhere.
 */
export async function keywordQuery(db: D1Database, userId: string, query: string, limit: number): Promise<string[]> {
  const pattern = "%" + query.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const rows = await db
    .prepare(
      `SELECT b.id, b.title, b.canonical_url, b.note, b.summary, l.description,
              (SELECT group_concat(t.name, ' ') FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id
                WHERE bt.bookmark_id = b.id) AS tag_names
       FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id
       WHERE b.user_id = ?1 AND (
         b.title LIKE ?2 ESCAPE '\\' OR b.canonical_url LIKE ?2 ESCAPE '\\' OR b.note LIKE ?2 ESCAPE '\\'
         OR b.summary LIKE ?2 ESCAPE '\\' OR l.description LIKE ?2 ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id
                    WHERE bt.bookmark_id = b.id AND t.name LIKE ?2 ESCAPE '\\'))
       ORDER BY b.created_at DESC LIMIT 200`,
    )
    .bind(userId, pattern)
    .all<{ id: string; title: string | null; canonical_url: string; note: string | null; summary: string | null; description: string | null; tag_names: string | null }>();
  const needle = query.toLowerCase();
  const wordStart = /^[a-z0-9]/i.test(query);
  const matches = (text: string | null): boolean => {
    if (!text) return false;
    const hay = text.toLowerCase();
    if (!wordStart) return hay.includes(needle);
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) {
      if (i === 0 || !/[a-z0-9]/.test(hay[i - 1]!)) return true;
    }
    return false;
  };
  return (rows.results ?? [])
    .filter((r) => [r.title, r.canonical_url, r.note, r.summary, r.description, r.tag_names].some(matches))
    .slice(0, limit)
    .map((r) => r.id);
}

/** Bookmark ids of one user ranked by similarity to `query`, best first (unfiltered). */
export async function semanticQuery(
  env: SemanticEnv,
  userId: string,
  query: string,
  limit: number,
): Promise<{ id: string; score: number }[]> {
  if (!env.VECTORIZE) throw new Error("SEMANTIC_SEARCH_UNAVAILABLE");
  const [vector] = await embedTexts(env.AI, [query]);
  const res = await env.VECTORIZE.query(vector!, {
    topK: limit,
    filter: { userId },
    returnValues: false,
    returnMetadata: "none",
  });
  return res.matches.map((m) => ({ id: m.id, score: m.score }));
}
