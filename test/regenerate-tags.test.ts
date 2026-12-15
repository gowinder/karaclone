// "Regenerate AI tags" maintenance job, with a fake Workers AI model.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { sha256Hex } from "../src/auth/api-key";
import { handleImportBatch } from "../src/queue/import-consumer";

let seq = 0;
async function seedUser(prefix: string, opts: { model?: boolean } = { model: true }) {
  const n = ++seq;
  const userId = `regen_${prefix}_${n}`;
  const keyId = (`9${n}`.padStart(4, "0") + "ffeeddccbbaa99887766").slice(0, 20);
  const secret = `${keyId}111111111111`;
  await env.DB.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
    .bind(userId, "Regen", `${userId}@test.com`, Date.now())
    .run();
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

async function seedBookmark(userId: string, id: string, title: string, tags: { name: string; by: "ai" | "human" }[], order: number) {
  await env.DB.prepare("INSERT INTO bookmarks (id, user_id, canonical_url, title, tagging_status, created_at) VALUES (?, ?, ?, ?, 'success', ?)")
    .bind(id, userId, `https://example.com/${id}`, title, 1_700_000_000_000 + order)
    .run();
  await env.DB.prepare("INSERT INTO bookmark_links (id, url) VALUES (?, ?)").bind(id, `https://example.com/${id}`).run();
  for (const t of tags) {
    await env.DB.prepare("INSERT OR IGNORE INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)")
      .bind(`${userId}_${t.name}`, userId, t.name, Date.now())
      .run();
    await env.DB.prepare("INSERT INTO bookmark_tags (bookmark_id, tag_id, attached_by, attached_at) VALUES (?, ?, ?, ?)")
      .bind(id, `${userId}_${t.name}`, t.by, Date.now())
      .run();
  }
}

/** Fake model: tags from the title; titles containing "FAIL" make the call throw. */
function fakeAi() {
  const calls: string[] = [];
  const ai = {
    run: async (_model: string, input: { messages: { role: string; content: string }[] }) => {
      const user = input.messages.find((m) => m.role === "user")!.content;
      calls.push(user);
      if (user.includes("FAIL")) throw new Error("model down");
      const words = user.split("\n")[0]!.split(" ").filter((w) => /^[A-Za-z]+$/.test(w));
      return { choices: [{ message: { content: JSON.stringify({ tags: words, description: `About ${words.join(" ")}` }) } }] };
    },
  };
  return { ai, calls };
}

async function tagsOf(bookmarkId: string) {
  const rows = await env.DB.prepare(
    "SELECT t.name, bt.attached_by FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = ? ORDER BY t.name",
  )
    .bind(bookmarkId)
    .all<{ name: string; attached_by: string }>();
  return rows.results.map((r) => `${r.name}:${r.attached_by}`);
}

async function caller(e: Env, apiKey: string) {
  const ctx = await createContext({
    env: e,
    req: new Request("https://example.com/", { headers: { Authorization: `Bearer ${apiKey}` } }),
    executionCtx: {} as ExecutionContext,
  });
  return appRouter.createCaller(ctx);
}

function runBatch(e: Env, body: unknown) {
  const outcome: { acked: boolean; retried?: { delaySeconds?: number } } = { acked: false };
  const batch = {
    queue: "karaclone-test-import",
    messages: [{ id: "m", attempts: 1, body, ack: () => { outcome.acked = true; }, retry: (o: { delaySeconds?: number }) => { outcome.retried = o; } }],
  } as unknown as MessageBatch<unknown>;
  return handleImportBatch(env.DB, batch, e).then(() => outcome);
}

describe("regenerate AI tags job", () => {
  it("replaces AI tags, keeps human tags, cleans up unused old tags, across continuation runs", async () => {
    const u = await seedUser("main");
    // 6 bookmarks → 2 runs of 5 + 1
    await seedBookmark(u.userId, "rg_1", "Generative transformers", [{ name: "生成式", by: "ai" }, { name: "reading", by: "human" }], 1);
    await seedBookmark(u.userId, "rg_2", "Bread baking", [{ name: "共享", by: "ai" }], 2);
    await seedBookmark(u.userId, "rg_3", "Mountain hiking", [{ name: "共享", by: "ai" }], 3);
    await seedBookmark(u.userId, "rg_4", "Espresso coffee", [], 4);
    await seedBookmark(u.userId, "rg_5", "Black holes", [], 5);
    await seedBookmark(u.userId, "rg_6", "Tomato garden", [{ name: "番茄", by: "ai" }], 6);
    const { ai, calls } = fakeAi();
    const sent: unknown[] = [];
    const e = { ...env, AI: ai, IMPORT_QUEUE: { send: async (m: unknown) => { sent.push(m); } }, LLM_CONFIG_KEY: "test-key" } as unknown as Env;

    const job = await (await caller(e, u.apiKey)).imports.startMaintenanceJob({ kind: "regenerate" });
    expect(job.kind).toBe("regenerate");

    const run1 = await runBatch(e, sent.pop());
    expect(run1.acked).toBe(true);
    expect(calls).toHaveLength(5);
    expect(sent).toHaveLength(1); // continued
    let row = await env.DB.prepare("SELECT status, total, processed, imported, failed FROM import_jobs WHERE id = ?").bind(job.id).first();
    expect(row).toEqual({ status: "running", total: 6, processed: 5, imported: 5, failed: 0 });

    await runBatch(e, sent.pop());
    expect(calls).toHaveLength(6);
    expect(sent).toHaveLength(0);
    row = await env.DB.prepare("SELECT status, total, processed, imported, failed FROM import_jobs WHERE id = ?").bind(job.id).first();
    expect(row).toEqual({ status: "success", total: 6, processed: 6, imported: 6, failed: 0 });

    expect(await tagsOf("rg_1")).toEqual(["Generative:ai", "reading:human", "transformers:ai"]);
    expect(await tagsOf("rg_6")).toEqual(["Tomato:ai", "garden:ai"]);
    const summary = await env.DB.prepare("SELECT summary FROM bookmarks WHERE id = 'rg_2'").first<{ summary: string }>();
    expect(summary?.summary).toBe("About Bread baking");
    // Old AI-only tags are gone; the human tag stays with an accurate count.
    const names = await env.DB.prepare("SELECT name, num_bookmarks FROM tags WHERE user_id = ? ORDER BY name").bind(u.userId).all<{ name: string; num_bookmarks: number }>();
    const byName = Object.fromEntries(names.results.map((r) => [r.name, r.num_bookmarks]));
    expect(Object.keys(byName)).not.toContain("生成式");
    expect(Object.keys(byName)).not.toContain("共享");
    expect(Object.keys(byName)).not.toContain("番茄");
    expect(byName["reading"]).toBe(1);
    expect(byName["Generative"]).toBe(1);

    const listed = await (await caller(e, u.apiKey)).imports.listImportJobs();
    expect(listed.find((j) => j.id === job.id)).toMatchObject({ kind: "regenerate", status: "success", imported: 6 });
  });

  it("a bookmark whose model call fails keeps its old tags; the job carries on", async () => {
    const u = await seedUser("fail");
    await seedBookmark(u.userId, "rgf_1", "FAIL please", [{ name: "旧标签", by: "ai" }], 1);
    await seedBookmark(u.userId, "rgf_2", "Works fine", [{ name: "旧的", by: "ai" }], 2);
    const { ai } = fakeAi();
    const sent: unknown[] = [];
    const e = { ...env, AI: ai, IMPORT_QUEUE: { send: async (m: unknown) => { sent.push(m); } }, LLM_CONFIG_KEY: "test-key" } as unknown as Env;
    const job = await (await caller(e, u.apiKey)).imports.startMaintenanceJob({ kind: "regenerate" });
    await runBatch(e, sent.pop());
    expect(await tagsOf("rgf_1")).toEqual(["旧标签:ai"]);
    expect(await tagsOf("rgf_2")).toEqual(["Works:ai", "fine:ai"]);
    const bm = await env.DB.prepare("SELECT tagging_status FROM bookmarks WHERE id = 'rgf_1'").first<{ tagging_status: string }>();
    expect(bm?.tagging_status).toBe("failure");
    const row = await env.DB.prepare("SELECT status, imported, failed FROM import_jobs WHERE id = ?").bind(job.id).first();
    expect(row).toEqual({ status: "success", imported: 1, failed: 1 });
  });

  it("is refused without a chat model, in the caller's language", async () => {
    const u = await seedUser("nomodel", { model: false });
    await expect((await caller(env as unknown as Env, u.apiKey)).imports.startMaintenanceJob({ kind: "regenerate" })).rejects.toThrow(
      "Choose a chat model in Settings first",
    );
  });
});
