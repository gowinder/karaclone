// "previews" maintenance job: re-fetch every bookmark's page metadata to fill in what is
// missing — the preview image (content.imageUrl, the mobile app's thumbnail), and the
// description and favicon if they are empty. Titles, tags and notes are never changed.
// Runs on the import queue like the other maintenance jobs (import_jobs, kind='previews').
//
// - PREVIEWS_PER_RUN bookmarks per queue invocation (one page fetch each, 5 s timeout),
//   then the same message is re-enqueued. import_jobs.processed is the checkpoint
//   (bookmarks in created_at, id order), so continuations and retries resume there.
// - Intranet links (localhost, private IPs, LAN names) are not fetched; they get the
//   "intranet" tag instead, which also tags bookmarks saved before that rule existed.
// - Progress: total = bookmarks, imported = got a preview image, failed = page unreachable
//   (intranet links are neither).
import { fetchPageMeta } from "../bookmarks/page-meta.js";
import { intranetTagStatements, isIntranetUrl } from "../url/intranet.js";

export const PREVIEWS_PER_RUN = 5;

export async function runRefreshPreviewsJob(
  env: Env,
  db: D1Database,
  message: { jobId: string; userId: string; sourceUrl: string; apiKeyEnc: string; kind: "previews" },
  opts: { perRun?: number; fetchImpl?: typeof fetch } = {},
): Promise<"done" | "continued"> {
  const { jobId, userId } = message;
  const job = await db
    .prepare("SELECT processed, imported, failed FROM import_jobs WHERE id = ?")
    .bind(jobId)
    .first<{ processed: number; imported: number; failed: number }>();
  if (!job) return "done";
  const total = (await db.prepare("SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?").bind(userId).first<{ n: number }>())?.n ?? 0;
  await db.prepare("UPDATE import_jobs SET status = 'running', total = ?, updated_at = ? WHERE id = ?").bind(total, Date.now(), jobId).run();

  const page = await db
    .prepare("SELECT id, canonical_url FROM bookmarks WHERE user_id = ? ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?")
    .bind(userId, opts.perRun ?? PREVIEWS_PER_RUN, job.processed)
    .all<{ id: string; canonical_url: string }>();

  let { processed, imported, failed } = job;
  for (const bm of page.results ?? []) {
    if (isIntranetUrl(bm.canonical_url)) {
      processed++;
      await db.batch([
        ...intranetTagStatements(db, userId, bm.id),
        db.prepare("UPDATE import_jobs SET processed = ?, updated_at = ? WHERE id = ?").bind(processed, Date.now(), jobId),
      ]);
      continue;
    }
    const meta = await fetchPageMeta(bm.canonical_url, { fetchImpl: opts.fetchImpl });
    const reached = !!(meta.title || meta.description || meta.favicon || meta.image);
    if (meta.image) imported++;
    if (!reached) failed++;
    processed++;
    const ops: D1PreparedStatement[] = [
      db
        .prepare("UPDATE import_jobs SET processed = ?, imported = ?, failed = ?, updated_at = ? WHERE id = ?")
        .bind(processed, imported, failed, Date.now(), jobId),
    ];
    if (reached) {
      ops.push(
        db
          .prepare(
            "UPDATE bookmark_links SET image_url = COALESCE(?, image_url), description = COALESCE(description, ?), favicon = COALESCE(favicon, ?), crawled_at = ? WHERE id = ?",
          )
          .bind(meta.image, meta.description, meta.favicon, Date.now(), bm.id),
        db.prepare("UPDATE bookmarks SET crawl_status = 'success' WHERE id = ?").bind(bm.id),
      );
    }
    await db.batch(ops); // checkpoint after every bookmark
  }

  if (processed < total && (page.results ?? []).length > 0) {
    await env.IMPORT_QUEUE.send(message);
    return "continued";
  }
  await db.prepare("UPDATE import_jobs SET status = 'success', error = NULL, updated_at = ? WHERE id = ?").bind(Date.now(), jobId).run();
  return "done";
}
