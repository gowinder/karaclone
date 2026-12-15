// "regenerate" maintenance job: re-tag every bookmark of one user with their current
// chat model (e.g. after switching models or tag language). Runs on the import queue
// like the other maintenance jobs (import_jobs, kind='regenerate').
//
// - AI tags are replaced, human tags are kept (enrichBookmark replaceAiTags). A bookmark
//   whose LLM call fails keeps its old tags and counts as failed; the job carries on.
// - Each queue invocation handles at most REGENERATE_PER_RUN bookmarks (one LLM call
//   each), then re-enqueues the same message. import_jobs.processed is the checkpoint
//   (bookmarks in created_at, id order), so continuations and retries resume there.
// - Progress: total = bookmarks, imported = re-tagged, failed = kept old tags.
import { enrichBookmark } from "./consumer.js";
import { indexBookmarkQuietly } from "../search/semantic.js";
import { LocalizedError } from "../i18n/server.js";

export const REGENERATE_PER_RUN = 5;

export async function hasChatModel(db: D1Database, userId: string): Promise<boolean> {
  const sel = await db
    .prepare("SELECT chat_model FROM user_llm_selection WHERE user_id = ?")
    .bind(userId)
    .first<{ chat_model: string | null }>();
  return !!sel?.chat_model;
}

export async function runRegenerateTagsJob(
  env: Env,
  db: D1Database,
  message: { jobId: string; userId: string; sourceUrl: string; apiKeyEnc: string; kind: "regenerate" },
  opts: { perRun?: number; fetchImpl?: typeof fetch } = {},
): Promise<"done" | "continued"> {
  const { jobId, userId } = message;
  if (!(await hasChatModel(db, userId))) throw new LocalizedError("server.tags.noModel");

  const job = await db
    .prepare("SELECT processed, imported, failed FROM import_jobs WHERE id = ?")
    .bind(jobId)
    .first<{ processed: number; imported: number; failed: number }>();
  if (!job) return "done";
  const total = await db.prepare("SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?").bind(userId).first<{ n: number }>();
  await db
    .prepare("UPDATE import_jobs SET status = 'running', total = ?, updated_at = ? WHERE id = ?")
    .bind(total?.n ?? 0, Date.now(), jobId)
    .run();

  const page = await db
    .prepare("SELECT id FROM bookmarks WHERE user_id = ? ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?")
    .bind(userId, opts.perRun ?? REGENERATE_PER_RUN, job.processed)
    .all<{ id: string }>();
  let { processed, imported, failed } = job;
  for (const { id } of page.results ?? []) {
    let status: "success" | "failure" = "success";
    try {
      const result = await enrichBookmark(db, env, id, opts.fetchImpl, { replaceAiTags: true });
      // The model was checked above; "skipped" here means the provider lost its key or URL.
      if (result === "skipped") throw new LocalizedError("server.tags.noModel");
      imported++;
    } catch (err) {
      if (err instanceof LocalizedError) throw err; // configuration problem: stop, don't burn through every bookmark
      status = "failure";
      failed++;
    }
    processed++;
    // Checkpoint after every bookmark so a crash or retry never re-tags twice.
    await db.batch([
      db.prepare("UPDATE bookmarks SET tagging_status = ? WHERE id = ?").bind(status, id),
      db
        .prepare("UPDATE import_jobs SET processed = ?, imported = ?, failed = ?, updated_at = ? WHERE id = ?")
        .bind(processed, imported, failed, Date.now(), jobId),
    ]);
    if (status === "success") await indexBookmarkQuietly(env, db, id);
  }

  if (processed < (total?.n ?? 0) && (page.results ?? []).length > 0) {
    await env.IMPORT_QUEUE.send(message);
    return "continued";
  }
  await db
    .prepare("UPDATE import_jobs SET status = 'success', error = NULL, updated_at = ? WHERE id = ?")
    .bind(Date.now(), jobId)
    .run();
  return "done";
}
