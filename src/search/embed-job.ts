// "embed" maintenance job: build / refresh the semantic search index for one user.
// Runs on the import queue like the other maintenance jobs (import_jobs, kind='embed').
//
// Each queue invocation embeds at most EMBED_PER_RUN bookmarks, then re-enqueues the
// same message to continue. This keeps every invocation small (free-plan limits on
// subrequests and CPU) and makes progress durable: bookmark_embeddings records what is
// already indexed, so a continuation or a retry only embeds what is still out of date.
//
// Progress columns: total = the user's bookmarks, imported = indexed and up to date,
// processed = same as imported. Errors (Workers AI / Vectorize down) are thrown and
// handled by the import consumer's retry policy.
import { loadIndexDocs, syncEmbeddings, type SemanticEnv } from "./semantic.js";
import { LocalizedError } from "../i18n/server.js";

export const EMBED_PER_RUN = 100;

export async function runEmbedJob(
  env: SemanticEnv & { IMPORT_QUEUE: Queue },
  db: D1Database,
  message: { jobId: string; userId: string; sourceUrl: string; apiKeyEnc: string; kind: "embed" },
  opts: { perRun?: number } = {},
): Promise<"done" | "continued"> {
  if (!env.VECTORIZE) throw new LocalizedError("server.search.unavailable");
  const { jobId, userId } = message;
  await db
    .prepare("UPDATE import_jobs SET status = 'running', updated_at = ? WHERE id = ?")
    .bind(Date.now(), jobId)
    .run();

  const docs = await loadIndexDocs(db, userId);
  const result = await syncEmbeddings(env, db, docs, { maxEmbed: opts.perRun ?? EMBED_PER_RUN });
  const indexed = result.upToDate + result.embedded;

  if (result.remaining > 0) {
    await db
      .prepare("UPDATE import_jobs SET total = ?, imported = ?, processed = ?, error = NULL, updated_at = ? WHERE id = ?")
      .bind(docs.length, indexed, indexed, Date.now(), jobId)
      .run();
    await env.IMPORT_QUEUE.send(message);
    return "continued";
  }

  await db
    .prepare(
      "UPDATE import_jobs SET status = 'success', total = ?, imported = ?, skipped = 0, failed = 0, processed = ?, error = NULL, updated_at = ? WHERE id = ?",
    )
    .bind(docs.length, indexed, indexed, Date.now(), jobId)
    .run();
  return "done";
}
