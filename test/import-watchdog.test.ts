// Hourly watchdog: re-drives self-chaining import/maintenance jobs whose queue chain broke.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { redriveStalledImportJobs, STALL_AFTER_MS } from "../src/queue/import-watchdog";

const USER = "wd_user";
const NOW = 2_000_000_000_000;
const OLD = NOW - STALL_AFTER_MS - 1;
// The workers suites share one D1: other files leave jobs behind, so only ours are checked.
const mine = (ids: string[]) => ids.filter((id) => id.startsWith("wd_")).sort();
const mineSent = (sent: unknown[]) => sent.filter((p) => String((p as { jobId: string }).jobId).startsWith("wd_"));

async function job(id: string, kind: string, status: string, updatedAt: number, startedAt: number | null = 1) {
  await env.DB.prepare(
    "INSERT INTO import_jobs (id, user_id, source_url, email, api_key_enc, kind, status, total, imported, skipped, failed, created_at, updated_at, started_at) VALUES (?, ?, 'file:x.html', '', '', ?, ?, 10, 0, 0, 0, 1, ?, ?)",
  )
    .bind(id, USER, kind, status, updatedAt, startedAt)
    .run();
}

describe("redriveStalledImportJobs", () => {
  it("re-enqueues only stalled self-chaining jobs, once", async () => {
    await env.DB.prepare("INSERT OR IGNORE INTO users (id, name, email, created_at) VALUES (?, 'W', 'wd@test.com', 1)").bind(USER).run();
    await job("wd_browser_stalled", "browser", "running", OLD);
    await job("wd_previews_stalled", "previews", "pending", OLD);
    await job("wd_browser_recent", "browser", "running", NOW - 60_000); // healthy chain, maybe in a 1 h backoff
    await job("wd_browser_uploading", "browser", "pending", OLD, null); // upload never finished
    await job("wd_browser_done", "browser", "success", OLD);
    await job("wd_import_stalled", "import", "running", OLD); // not self-chaining: left to retry
    const sent: unknown[] = [];
    const queue = { send: async (p: unknown) => { sent.push(p); } };
    try {
      const ids = await redriveStalledImportJobs(env.DB, queue, NOW);
      expect(mine(ids)).toEqual(["wd_browser_stalled", "wd_previews_stalled"]);
      expect(sent).toContainEqual({ jobId: "wd_browser_stalled", userId: USER, sourceUrl: "file:x.html", apiKeyEnc: "", kind: "browser" });
      const row = await env.DB.prepare("SELECT status, updated_at FROM import_jobs WHERE id = 'wd_browser_stalled'").first();
      expect(row).toEqual({ status: "running", updated_at: NOW });
      // the claim bumped updated_at: an overlapping or the next run doesn't re-drive again
      expect(mine(await redriveStalledImportJobs(env.DB, queue, NOW + 1))).toEqual([]);
      expect(mineSent(sent)).toHaveLength(2);
    } finally {
      await env.DB.prepare("DELETE FROM import_jobs WHERE user_id = ?").bind(USER).run();
    }
  });

  it("a failed send leaves the job for a later run", async () => {
    await env.DB.prepare("INSERT OR IGNORE INTO users (id, name, email, created_at) VALUES (?, 'W', 'wd@test.com', 1)").bind(USER).run();
    await job("wd_send_fails", "embed", "running", OLD);
    try {
      const ids = await redriveStalledImportJobs(env.DB, { send: async () => { throw new Error("queue down"); } }, NOW);
      expect(mine(ids)).toEqual([]);
      const again: unknown[] = [];
      expect(mine(await redriveStalledImportJobs(env.DB, { send: async (p) => { again.push(p); } }, NOW + STALL_AFTER_MS + 1))).toEqual(["wd_send_fails"]);
    } finally {
      await env.DB.prepare("DELETE FROM import_jobs WHERE user_id = ?").bind(USER).run();
    }
  });
});
