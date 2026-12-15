// "browser" import job: imports the items the dashboard uploaded to import_items (parsed
// from a Chrome/Edge/Firefox/Safari bookmark export), a few per queue run.
//
// Per item (status in import_items is the checkpoint):
//   pending → saved: canonicalize, dedupe, insert bookmark (file title, original date,
//                    source 'import') + folder tags attached as 'human'. An URL the user
//                    already has gets the folder tags and counts as skipped.
//   saved → done:    fetch page metadata, tag with the user's chat model (enrichBookmark;
//                    no model → untagged), index for semantic search.
// Pacing: BROWSER_IMPORT_PER_RUN items per run, then re-enqueue after
// BROWSER_IMPORT_PACE_SECONDS (≈20 LLM calls/min; one queue message per 3 bookmarks keeps a
// 5,000-item import near 5k of the Queues free plan's 10k operations/day). Runs are kept
// small to stay near the free plan's 10 ms CPU (runs of 3 measured ~100 ms while the LLM
// key's PBKDF2 ran per item; it is now cached, see src/auth/secret-box.ts). A run the
// runtime kills (exceededCpu) never re-enqueues: the hourly watchdog
// (src/queue/import-watchdog.ts) re-drives a job whose chain broke. A rate-limited model (429, Workers AI
// capacity/allocation errors) pauses the job with a doubling delay instead of failing items.
import { canonicalizeUrl } from "../url/canonicalize.js";
import { fetchPageMeta } from "../bookmarks/page-meta.js";
import { enrichBookmark } from "../queue/consumer.js";
import { indexBookmarkQuietly } from "../search/semantic.js";
import { intranetTagStatements, isIntranetUrl } from "../url/intranet.js";

export const BROWSER_IMPORT_PER_RUN = 3;
export const BROWSER_IMPORT_PACE_SECONDS = 9;
const MIN_BACKOFF_SECONDS = 60;
export const MAX_BACKOFF_SECONDS = 3600;

export type BrowserImportMessage = {
  jobId: string;
  userId: string;
  sourceUrl: string;
  apiKeyEnc: string;
  kind: "browser";
  /** Seconds of the last rate-limit pause; doubles on each consecutive pause. */
  backoff?: number;
};

type ItemRow = {
  seq: number;
  url: string;
  title: string | null;
  added_at: number | null;
  folders: string;
  status: "pending" | "saved";
  bookmark_id: string | null;
};

export function isRateLimitError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err);
  return /LLM request failed: 429\b|\b429\b.*too many|rate.?limit|capacity temporarily exceeded|daily free allocation|\b4006\b|\b3040\b/i.test(msg);
}

class RateLimited extends Error {}

function folderNames(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()) : [];
  } catch {
    return [];
  }
}

async function folderTagIds(db: D1Database, userId: string, names: string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const now = Date.now();
  await db.batch(
    names.map((n) => db.prepare("INSERT OR IGNORE INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), userId, n, now)),
  );
  const rows = await db
    .prepare(`SELECT id FROM tags WHERE user_id = ? AND name IN (${names.map(() => "?").join(",")})`)
    .bind(userId, ...names)
    .all<{ id: string }>();
  return (rows.results ?? []).map((r) => r.id);
}

/** A folder is a human tag: attaching it upgrades an existing AI link (spec: human wins). */
function attachHuman(db: D1Database, bookmarkId: string, tagId: string, now: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO bookmark_tags (bookmark_id, tag_id, attached_by, attached_at) VALUES (?, ?, 'human', ?)
       ON CONFLICT(bookmark_id, tag_id) DO UPDATE SET attached_by = 'human'`,
    )
    .bind(bookmarkId, tagId, now);
}

function setItem(db: D1Database, jobId: string, seq: number, status: string, bookmarkId: string | null, error: string | null) {
  return db
    .prepare("UPDATE import_items SET status = ?, bookmark_id = COALESCE(?, bookmark_id), error = ? WHERE job_id = ? AND seq = ?")
    .bind(status, bookmarkId, error, jobId, seq);
}

/** pending → saved | skipped | failed */
async function saveItem(
  db: D1Database,
  jobId: string,
  userId: string,
  item: ItemRow,
  startedAt: number | null,
): Promise<string | null> {
  let canonical: string;
  try {
    canonical = canonicalizeUrl(item.url);
  } catch {
    await setItem(db, jobId, item.seq, "failed", null, "invalid URL").run();
    return null;
  }
  const now = Date.now();
  const tagIds = await folderTagIds(db, userId, folderNames(item.folders));
  const existing = await db
    .prepare("SELECT id FROM bookmarks WHERE user_id = ? AND canonical_url = ?")
    .bind(userId, canonical)
    .first<{ id: string }>();
  if (existing) {
    await db.batch([...tagIds.map((t) => attachHuman(db, existing.id, t, now)), setItem(db, jobId, item.seq, "skipped", existing.id, null)]);
    return null;
  }
  const id = crypto.randomUUID();
  // Undated items (Safari writes no ADD_DATE) share the import's start time, minus seq ms so
  // the list keeps the file's order instead of the order the queue runs reached them.
  const createdAt =
    item.added_at && item.added_at > 0 && item.added_at <= now ? item.added_at : Math.min(startedAt ?? now, now) - item.seq;
  const title = item.title?.trim() || null;
  await db.batch([
    db
      .prepare(
        "INSERT INTO bookmarks (id, user_id, canonical_url, title, source, crawl_status, tagging_status, created_at, modified_at) VALUES (?, ?, ?, ?, 'import', 'pending', 'pending', ?, ?)",
      )
      .bind(id, userId, canonical, title, createdAt, now),
    db
      .prepare("INSERT INTO bookmark_links (id, url, title, description, favicon, crawled_at) VALUES (?, ?, ?, NULL, NULL, NULL)")
      .bind(id, canonical, title),
    ...tagIds.map((t) => attachHuman(db, id, t, now)),
    ...(isIntranetUrl(canonical) ? intranetTagStatements(db, userId, id, now) : []),
    setItem(db, jobId, item.seq, "saved", id, null),
  ]);
  return id;
}

/** saved → done. Throws RateLimited when the model asks us to slow down. */
async function enrichItem(env: Env, db: D1Database, jobId: string, seq: number, bookmarkId: string, fetchImpl?: typeof fetch): Promise<void> {
  const bm = await db.prepare("SELECT canonical_url FROM bookmarks WHERE id = ?").bind(bookmarkId).first<{ canonical_url: string }>();
  if (!bm) {
    // deleted by the user meanwhile
    await setItem(db, jobId, seq, "done", null, null).run();
    return;
  }
  // intranet links can't be reached from the Worker: don't wait for a timeout
  const meta = isIntranetUrl(bm.canonical_url)
    ? { title: null, description: null, favicon: null, image: null }
    : await fetchPageMeta(bm.canonical_url, { fetchImpl });
  const gotMeta = !!(meta.title || meta.description || meta.favicon || meta.image);
  await db.batch([
    db
      .prepare("UPDATE bookmark_links SET title = COALESCE(title, ?), description = ?, favicon = ?, image_url = ?, crawled_at = ? WHERE id = ?")
      .bind(meta.title, meta.description, meta.favicon, meta.image, Date.now(), bookmarkId),
    db
      .prepare("UPDATE bookmarks SET title = COALESCE(title, ?), crawl_status = ? WHERE id = ?")
      .bind(meta.title, gotMeta ? "success" : "failure", bookmarkId),
  ]);

  let tagging: "success" | "failure" | null;
  try {
    tagging = (await enrichBookmark(db, env, bookmarkId, fetchImpl)) === "tagged" ? "success" : null;
  } catch (err) {
    if (isRateLimitError(err)) throw new RateLimited(String(err));
    tagging = "failure";
  }
  await db.batch([
    db.prepare("UPDATE bookmarks SET tagging_status = ? WHERE id = ?").bind(tagging, bookmarkId),
    setItem(db, jobId, seq, "done", null, null),
  ]);
  await indexBookmarkQuietly(env, db, bookmarkId);
}

async function writeProgress(db: D1Database, jobId: string): Promise<number> {
  const rows = await db
    .prepare("SELECT status, COUNT(*) AS n FROM import_items WHERE job_id = ? GROUP BY status")
    .bind(jobId)
    .all<{ status: string; n: number }>();
  const by: Record<string, number> = {};
  for (const r of rows.results ?? []) by[r.status] = r.n;
  const imported = by.done ?? 0, skipped = by.skipped ?? 0, failed = by.failed ?? 0;
  await db
    .prepare("UPDATE import_jobs SET imported = ?, skipped = ?, failed = ?, processed = ?, updated_at = ? WHERE id = ?")
    .bind(imported, skipped, failed, imported + skipped + failed, Date.now(), jobId)
    .run();
  return (by.pending ?? 0) + (by.saved ?? 0);
}

export async function runBrowserImportJob(
  env: Env,
  db: D1Database,
  message: BrowserImportMessage,
  opts: { perRun?: number; fetchImpl?: typeof fetch } = {},
): Promise<"done" | "continued" | "paused"> {
  const { jobId, userId } = message;
  await db.prepare("UPDATE import_jobs SET status = 'running', error = NULL, updated_at = ? WHERE id = ?").bind(Date.now(), jobId).run();

  const job = await db.prepare("SELECT started_at FROM import_jobs WHERE id = ?").bind(jobId).first<{ started_at: number | null }>();
  const startedAt = job?.started_at ?? null;

  const batch = await db
    .prepare(
      "SELECT seq, url, title, added_at, folders, status, bookmark_id FROM import_items WHERE job_id = ? AND status IN ('pending', 'saved') ORDER BY seq LIMIT ?",
    )
    .bind(jobId, opts.perRun ?? BROWSER_IMPORT_PER_RUN)
    .all<ItemRow>();

  for (const item of batch.results ?? []) {
    let bookmarkId = item.bookmark_id;
    if (item.status === "pending") bookmarkId = await saveItem(db, jobId, userId, item, startedAt);
    if (!bookmarkId) {
      await writeProgress(db, jobId);
      continue;
    }
    try {
      await enrichItem(env, db, jobId, item.seq, bookmarkId, opts.fetchImpl);
    } catch (err) {
      if (!(err instanceof RateLimited)) throw err;
      const backoff = Math.min(MAX_BACKOFF_SECONDS, Math.max(MIN_BACKOFF_SECONDS, (message.backoff ?? 0) * 2));
      await writeProgress(db, jobId);
      await env.IMPORT_QUEUE.send({ ...message, backoff }, { delaySeconds: backoff });
      return "paused";
    }
    await writeProgress(db, jobId);
  }

  const remaining = await writeProgress(db, jobId);
  if (remaining > 0) {
    const next: BrowserImportMessage = { ...message };
    delete next.backoff; // made progress: the next pause starts from the minimum again
    await env.IMPORT_QUEUE.send(next, { delaySeconds: BROWSER_IMPORT_PACE_SECONDS });
    return "continued";
  }
  await db.batch([
    db.prepare("UPDATE import_jobs SET status = 'success', error = NULL, updated_at = ? WHERE id = ?").bind(Date.now(), jobId),
    db.prepare("DELETE FROM import_items WHERE job_id = ?").bind(jobId),
  ]);
  return "done";
}
