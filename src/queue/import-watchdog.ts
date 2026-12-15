// Watchdog for self-chaining maintenance/import jobs (browser, embed, previews, regenerate).
// Each queue run handles a small batch and re-enqueues the next one itself. If the runtime
// kills a run (CPU/memory/wall-time limit), no code of ours runs: Queues redelivers the
// message up to max_retries and then drops it (the import queue has no DLQ), and the job
// stays "running" with nothing queued. The hourly cron calls this to re-drive such jobs.
//
// A job is stalled when it is pending/running and has not been touched for longer than the
// longest legitimate gap between runs (the 1 h rate-limit backoff) plus a margin, so a
// healthy chain is never doubled. The claim is a conditional UPDATE on updated_at, so two
// overlapping cron invocations re-drive a job at most once.
import { MAX_BACKOFF_SECONDS } from "../import/browser-import-job.js";

export const STALL_AFTER_MS = MAX_BACKOFF_SECONDS * 1000 + 15 * 60 * 1000;
const MAX_PER_INVOCATION = 10;
const SELF_CHAINING_KINDS = ["browser", "embed", "previews", "regenerate"];

export async function redriveStalledImportJobs(
  db: D1Database,
  queue: { send: (payload: unknown, options?: { delaySeconds?: number }) => Promise<unknown> },
  now = Date.now(),
): Promise<string[]> {
  const kinds = SELF_CHAINING_KINDS.map(() => "?").join(",");
  const rows = await db
    .prepare(
      `SELECT id, user_id, source_url, api_key_enc, kind, updated_at FROM import_jobs
       WHERE status IN ('pending', 'running') AND kind IN (${kinds}) AND updated_at < ?
         AND (kind <> 'browser' OR started_at IS NOT NULL)
       ORDER BY updated_at ASC LIMIT ?`,
    )
    .bind(...SELF_CHAINING_KINDS, now - STALL_AFTER_MS, MAX_PER_INVOCATION)
    .all<{ id: string; user_id: string; source_url: string; api_key_enc: string; kind: string; updated_at: number }>();

  const redriven: string[] = [];
  for (const job of rows.results ?? []) {
    const claim = await db
      .prepare("UPDATE import_jobs SET updated_at = ? WHERE id = ? AND updated_at = ? AND status IN ('pending', 'running')")
      .bind(now, job.id, job.updated_at)
      .run();
    if (!claim.meta.changes) continue;
    try {
      await queue.send({ jobId: job.id, userId: job.user_id, sourceUrl: job.source_url, apiKeyEnc: job.api_key_enc, kind: job.kind });
      redriven.push(job.id);
      console.log(JSON.stringify({ event: "import_job_redriven", jobId: job.id, kind: job.kind, idleMs: now - job.updated_at }));
    } catch (err) {
      // updated_at was bumped, so the next hourly run tries again after STALL_AFTER_MS.
      console.error(JSON.stringify({ event: "import_job_redrive_failed", jobId: job.id, error: String(err) }));
    }
  }
  return redriven;
}
