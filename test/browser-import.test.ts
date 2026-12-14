// Browser bookmark import: upload API + "browser" queue job (fake page fetch and model).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { sha256Hex } from "../src/auth/api-key";
import { handleImportBatch } from "../src/queue/import-consumer";
import { BROWSER_IMPORT_PACE_SECONDS, BROWSER_IMPORT_PER_RUN, isRateLimitError } from "../src/import/browser-import-job";

let seq = 0;
type Item = { url: string; title: string | null; addedAt: number | null; folders: string[] };

async function seedUser(prefix: string, opts: { model?: boolean } = { model: true }) {
  const n = ++seq;
  const userId = `bi_${prefix}_${n}`;
  const keyId = (`6${n}`.padStart(4, "0") + "aa11bb22cc33dd44ee55").slice(0, 20);
  const secret = `${keyId}333333333333`;
  await env.DB.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)").bind(userId, "B", `${userId}@test.com`, Date.now()).run();
  await env.DB.prepare("INSERT INTO api_keys (id, user_id, key_id, secret_hash, name, scope, created_at) VALUES (?, ?, ?, ?, ?, 'fullaccess', ?)")
    .bind(`ak_${userId}`, userId, keyId, await sha256Hex(secret), "k", Date.now())
    .run();
  if (opts.model) {
    await env.DB.prepare(
      "INSERT INTO user_llm_selection (user_id, chat_provider, chat_model, embedding_provider, embedding_model, updated_at) VALUES (?, 'workers-ai', '@cf/meta/llama-3.1-8b-instruct-fast', NULL, NULL, ?)",
    )
      .bind(userId, Date.now())
      .run();
  }
  return { userId, apiKey: `ak2_${keyId}_${secret}` };
}

/** Env with a capturing queue, a fake model (tags from the title) and fake page fetches. */
function testEnv(opts: { ai?: (title: string) => unknown } = {}) {
  const sent: { body: Record<string, unknown>; delaySeconds?: number }[] = [];
  const aiCalls: string[] = [];
  const ai = {
    run: async (_m: string, input: { messages: { role: string; content: string }[] }) => {
      const user = input.messages.find((m) => m.role === "user")!.content;
      aiCalls.push(user);
      if (opts.ai) return opts.ai(user);
      const words = user.split("\n")[0]!.split(/\s+/).filter((w) => /^[A-Za-z]{3,}$/.test(w)).slice(0, 3);
      return { choices: [{ message: { content: JSON.stringify({ tags: words.length ? words : ["misc"], description: "AI summary" }) } }] };
    },
  };
  const e = {
    ...env,
    AI: ai,
    LLM_CONFIG_KEY: "test-key",
    IMPORT_QUEUE: { send: async (body: Record<string, unknown>, o?: { delaySeconds?: number }) => { sent.push({ body, delaySeconds: o?.delaySeconds }); } },
  } as unknown as Env;
  const fetchImpl = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("unreachable")) throw new Error("network down");
    return new Response(`<html><head><title>Page of ${u}</title><meta name="description" content="Description of ${u}"></head></html>`, {
      headers: { "content-type": "text/html" },
    });
  }) as typeof fetch;
  return { e, sent, aiCalls, fetchImpl };
}

async function caller(e: Env, apiKey: string) {
  const ctx = await createContext({
    env: e,
    req: new Request("https://example.com/", { headers: { Authorization: `Bearer ${apiKey}` } }),
    executionCtx: { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  });
  return appRouter.createCaller(ctx);
}

async function runQueued(t: ReturnType<typeof testEnv>) {
  const next = t.sent.shift();
  if (!next) throw new Error("nothing queued");
  const outcome: { retried?: { delaySeconds?: number } } = {};
  const batch = {
    queue: "karaclone-test-import",
    messages: [{ id: "m", attempts: 1, body: next.body, ack: () => {}, retry: (o: { delaySeconds?: number }) => { outcome.retried = o; } }],
  } as unknown as MessageBatch<unknown>;
  await handleImportBatch(env.DB, batch, t.e, { fetchImpl: t.fetchImpl });
  return { queued: next, outcome };
}

async function upload(c: Awaited<ReturnType<typeof caller>>, items: Item[], chunk = 200) {
  const { jobId } = await c.imports.createBrowserImport({ fileName: "bookmarks.html", total: items.length });
  for (let i = 0; i < items.length; i += chunk) await c.imports.addBrowserImportItems({ jobId, offset: i, items: items.slice(i, i + chunk) });
  return jobId;
}

async function code(p: Promise<unknown>) {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof TRPCError ? e.code : String(e);
  }
}

async function bookmarksOf(userId: string) {
  const rows = await env.DB.prepare(
    `SELECT b.id, b.canonical_url, b.title, b.created_at, b.source, b.crawl_status, b.tagging_status, l.description,
       (SELECT group_concat(t.name || ':' || bt.attached_by, ', ') FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = b.id) AS tags
     FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id WHERE b.user_id = ? ORDER BY b.canonical_url`,
  )
    .bind(userId)
    .all<{ id: string; canonical_url: string; title: string; created_at: number; source: string; crawl_status: string; tagging_status: string | null; description: string | null; tags: string | null }>();
  return rows.results;
}

describe("browser import API", () => {
  it("uploads in idempotent chunks and starts the job", async () => {
    const u = await seedUser("api");
    const t = testEnv();
    const c = await caller(t.e, u.apiKey);
    const items: Item[] = Array.from({ length: 5 }, (_, i) => ({ url: `https://example.com/api/${i}`, title: `T${i}`, addedAt: null, folders: [] }));
    const { jobId } = await c.imports.createBrowserImport({ fileName: "bookmarks.html", total: 5 });
    expect(await c.imports.addBrowserImportItems({ jobId, offset: 0, items: items.slice(0, 3) })).toEqual({ received: 3 });
    expect(await c.imports.addBrowserImportItems({ jobId, offset: 0, items: items.slice(0, 3) })).toEqual({ received: 3 }); // resend
    expect(await c.imports.addBrowserImportItems({ jobId, offset: 3, items: items.slice(3) })).toEqual({ received: 5 });
    const job = await c.imports.startBrowserImport({ jobId });
    expect(job).toMatchObject({ kind: "browser", status: "pending", total: 5, sourceUrl: "file:bookmarks.html" });
    expect(t.sent).toEqual([{ body: { jobId, userId: u.userId, sourceUrl: "file:bookmarks.html", apiKeyEnc: "", kind: "browser" }, delaySeconds: undefined }]);
    // once started, no more uploads or starts
    expect(await code(c.imports.addBrowserImportItems({ jobId, offset: 5, items: items.slice(0, 1) }))).toBe("BAD_REQUEST");
    expect(await code(c.imports.startBrowserImport({ jobId }))).toBe("BAD_REQUEST");
  });

  it("enforces ownership, the 5,000 cap and non-empty uploads", async () => {
    const a = await seedUser("own");
    const b = await seedUser("own_other");
    const t = testEnv();
    const ca = await caller(t.e, a.apiKey);
    const cb = await caller(t.e, b.apiKey);
    expect(await code(ca.imports.createBrowserImport({ fileName: "x.html", total: 5001 }))).toBe("BAD_REQUEST");
    const { jobId } = await ca.imports.createBrowserImport({ fileName: "x.html", total: 1 });
    expect(await code(cb.imports.addBrowserImportItems({ jobId, offset: 0, items: [{ url: "https://x.test", title: null, addedAt: null, folders: [] }] }))).toBe("FORBIDDEN");
    expect(await code(cb.imports.startBrowserImport({ jobId }))).toBe("FORBIDDEN");
    expect(await code(ca.imports.addBrowserImportItems({ jobId, offset: 4999, items: [
      { url: "https://x.test/1", title: null, addedAt: null, folders: [] },
      { url: "https://x.test/2", title: null, addedAt: null, folders: [] },
    ] }))).toBe("BAD_REQUEST");
    expect(await code(ca.imports.startBrowserImport({ jobId }))).toBe("BAD_REQUEST"); // nothing uploaded
    // an abandoned upload can be deleted, with its items
    expect(await ca.imports.deleteImportJob({ jobId })).toEqual({ success: true });
    expect(await code(ca.imports.deleteImportJob({ jobId }))).toBe("NOT_FOUND");
  });
});

describe("browser import job", () => {
  it("imports with original dates, folder tags as human, metadata and AI tags, paced across runs", async () => {
    const u = await seedUser("job");
    const t = testEnv();
    const c = await caller(t.e, u.apiKey);
    const items: Item[] = [
      ...Array.from({ length: 11 }, (_, i) => ({ url: `https://example.com/p/${i}`, title: `Page number ${i}`, addedAt: 1_500_000_000_000 + i, folders: ["Reading"] })),
      { url: "not a url", title: "Broken", addedAt: null, folders: [] },
    ];
    const jobId = await upload(c, items);
    await c.imports.startBrowserImport({ jobId });

    const run1 = await runQueued(t);
    expect(run1.queued.delaySeconds).toBeUndefined();
    expect(t.sent[0]!.delaySeconds).toBe(BROWSER_IMPORT_PACE_SECONDS); // paced continuation
    expect(t.aiCalls).toHaveLength(BROWSER_IMPORT_PER_RUN);
    let runs = 1;
    while (t.sent.length) {
      await runQueued(t);
      runs++;
    }
    expect(runs).toBe(Math.ceil(items.length / BROWSER_IMPORT_PER_RUN));

    const job = await env.DB.prepare("SELECT status, total, imported, skipped, failed, processed FROM import_jobs WHERE id = ?").bind(jobId).first();
    expect(job).toEqual({ status: "success", total: 12, imported: 11, skipped: 0, failed: 1, processed: 12 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM import_items WHERE job_id = ?").bind(jobId).first()).toEqual({ n: 0 });

    const bms = await bookmarksOf(u.userId);
    expect(bms).toHaveLength(11);
    const first = bms.find((b) => b.canonical_url === "https://example.com/p/0")!;
    expect(first).toMatchObject({
      title: "Page number 0", // the file's title wins over the page's
      created_at: 1_500_000_000_000,
      source: "import",
      crawl_status: "success",
      tagging_status: "success",
      description: "Description of https://example.com/p/0",
    });
    expect(first.tags!.split(", ").sort()).toEqual(["Page:ai", "Reading:human", "number:ai"]);
  });

  it("an URL that is already saved is skipped but gets the folder tags; duplicates within the file too", async () => {
    const u = await seedUser("dup");
    const t = testEnv();
    const c = await caller(t.e, u.apiKey);
    await env.DB.prepare("INSERT INTO bookmarks (id, user_id, canonical_url, title, created_at) VALUES ('bi_existing', ?, 'https://example.com/have', 'Have it', 1)").bind(u.userId).run();
    const jobId = await upload(c, [
      { url: "https://example.com/have#section", title: "Have it again", addedAt: null, folders: ["Work", "Docs"] },
      { url: "https://example.com/new/", title: "New one", addedAt: null, folders: [] },
      { url: "https://example.com/new", title: "Same after canonicalizing", addedAt: null, folders: ["Later"] },
    ]);
    await c.imports.startBrowserImport({ jobId });
    await runQueued(t);
    const job = await env.DB.prepare("SELECT status, imported, skipped, failed FROM import_jobs WHERE id = ?").bind(jobId).first();
    expect(job).toEqual({ status: "success", imported: 1, skipped: 2, failed: 0 });
    const bms = await bookmarksOf(u.userId);
    expect(bms.map((b) => b.canonical_url)).toEqual(["https://example.com/have", "https://example.com/new"]);
    expect(bms[0]!.title).toBe("Have it"); // untouched
    expect(bms[0]!.tags!.split(", ").sort()).toEqual(["Docs:human", "Work:human"]);
    expect(bms[1]!.tags!.split(", ")).toContain("Later:human");
  });

  it("without a chat model, bookmarks are imported untagged; unreachable pages still import", async () => {
    const u = await seedUser("nomodel", { model: false });
    const t = testEnv();
    const c = await caller(t.e, u.apiKey);
    const jobId = await upload(c, [{ url: "https://unreachable.example/x", title: "Offline page", addedAt: null, folders: ["Old"] }]);
    await c.imports.startBrowserImport({ jobId });
    await runQueued(t);
    expect(t.aiCalls).toHaveLength(0);
    const [bm] = await bookmarksOf(u.userId);
    expect(bm).toMatchObject({ title: "Offline page", crawl_status: "failure", tagging_status: null, tags: "Old:human" });
  });

  it("undated items (Safari) share the start time minus seq, so the list keeps the file's order", async () => {
    const u = await seedUser("undated", { model: false });
    const t = testEnv();
    const c = await caller(t.e, u.apiKey);
    const jobId = await upload(c, [
      { url: "https://example.com/u-first", title: "First", addedAt: null, folders: [] },
      { url: "https://example.com/u-dated", title: "Dated", addedAt: 1_400_000_000_000, folders: [] },
      { url: "https://example.com/u-third", title: "Third", addedAt: null, folders: [] },
    ]);
    await c.imports.startBrowserImport({ jobId });
    const { started_at } = (await env.DB.prepare("SELECT started_at FROM import_jobs WHERE id = ?").bind(jobId).first<{ started_at: number }>())!;
    await runQueued(t);
    const byUrl = Object.fromEntries((await bookmarksOf(u.userId)).map((b) => [b.canonical_url, b.created_at]));
    expect(byUrl["https://example.com/u-first"]).toBe(started_at - 0);
    expect(byUrl["https://example.com/u-dated"]).toBe(1_400_000_000_000);
    expect(byUrl["https://example.com/u-third"]).toBe(started_at - 2);
  });

  it("a rate-limited model pauses with a doubling delay and loses nothing", async () => {
    const u = await seedUser("ratelimit");
    let limited = 2;
    const t = testEnv({
      ai: () => {
        if (limited-- > 0) throw new Error("3040: Capacity temporarily exceeded, please try again.");
        return { choices: [{ message: { content: JSON.stringify({ tags: ["ok"], description: null }) } }] };
      },
    });
    const c = await caller(t.e, u.apiKey);
    const jobId = await upload(c, [
      { url: "https://example.com/rl/1", title: "One", addedAt: null, folders: [] },
      { url: "https://example.com/rl/2", title: "Two", addedAt: null, folders: [] },
    ]);
    await c.imports.startBrowserImport({ jobId });
    await runQueued(t);
    expect(t.sent[0]).toMatchObject({ delaySeconds: 60, body: { backoff: 60 } });
    await runQueued(t);
    expect(t.sent[0]).toMatchObject({ delaySeconds: 120, body: { backoff: 120 } });
    await runQueued(t); // model is back
    expect(t.sent).toHaveLength(0);
    const job = await env.DB.prepare("SELECT status, imported, failed FROM import_jobs WHERE id = ?").bind(jobId).first();
    expect(job).toEqual({ status: "success", imported: 2, failed: 0 });
    const bms = await bookmarksOf(u.userId);
    expect(bms.map((b) => `${b.title}:${b.tagging_status}:${b.tags}`)).toEqual(["One:success:ok:ai", "Two:success:ok:ai"]);
  });

  it("recognizes rate-limit errors from each provider", () => {
    expect(isRateLimitError(new Error("LLM request failed: 429 {\"error\":\"rate_limit_exceeded\"}"))).toBe(true);
    expect(isRateLimitError(new Error("4006: you have used up your daily free allocation of 10,000 neurons"))).toBe(true);
    expect(isRateLimitError(new Error("LLM request failed: 500 oops"))).toBe(false);
    expect(isRateLimitError(new Error("tag parse failed: schema_violation"))).toBe(false);
  });

  it("folder tags survive Regenerate AI tags", async () => {
    const u = await seedUser("regen");
    const t = testEnv();
    const c = await caller(t.e, u.apiKey);
    const jobId = await upload(c, [{ url: "https://example.com/rg", title: "Garden tomatoes", addedAt: null, folders: ["Hobbies"] }]);
    await c.imports.startBrowserImport({ jobId });
    await runQueued(t);
    await c.imports.startMaintenanceJob({ kind: "regenerate" });
    await runQueued(t);
    const [bm] = await bookmarksOf(u.userId);
    expect(bm!.tags!.split(", ")).toContain("Hobbies:human");
  });
});
