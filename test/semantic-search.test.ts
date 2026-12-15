// Semantic search with in-memory fakes: Vectorize is remote-only, and real embeddings
// would make the tests slow, paid and non-deterministic. The fake embedder hashes words
// into the 1024 dimensions, so texts sharing words are similar, like real embeddings.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { sha256Hex } from "../src/auth/api-key";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  bookmarkEmbeddingText,
  filterRelevant,
  indexBookmarkQuietly,
  loadIndexDocs,
  syncEmbeddings,
} from "../src/search/semantic";
import { handleImportBatch } from "../src/queue/import-consumer";

// ---------- fakes ----------

function fakeEmbed(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9]+|[一-鿿]/g) ?? [];
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) h = Math.imul(h ^ tok.charCodeAt(i), 16777619);
    v[(h >>> 0) % EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

function makeFakeAi() {
  const calls: { model: string; texts: string[] }[] = [];
  const ai = {
    async run(model: string, input: { text: string[] }) {
      calls.push({ model, texts: input.text });
      return { shape: [input.text.length, EMBEDDING_DIMENSIONS], data: input.text.map(fakeEmbed) };
    },
  };
  return { ai: ai as unknown as Ai, calls };
}

function makeFakeVectorize() {
  const store = new Map<string, { values: number[]; metadata: Record<string, unknown> }>();
  const vec = {
    store,
    async upsert(vectors: VectorizeVector[]) {
      for (const v of vectors) store.set(v.id, { values: [...(v.values as number[])], metadata: { ...(v.metadata ?? {}) } });
      return { mutationId: "m" };
    },
    async deleteByIds(ids: string[]) {
      for (const id of ids) store.delete(id);
      return { mutationId: "m" };
    },
    async query(vector: number[], opts: { topK?: number; filter?: Record<string, unknown> }) {
      const matches = [...store.entries()]
        .filter(([, v]) => Object.entries(opts.filter ?? {}).every(([k, want]) => v.metadata[k] === want))
        .map(([id, v]) => ({ id, score: v.values.reduce((s, x, i) => s + x * vector[i]!, 0) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, opts.topK ?? 5);
      return { matches, count: matches.length };
    },
  };
  return vec;
}

function semanticEnv(extra: Record<string, unknown> = {}) {
  const fakeAi = makeFakeAi();
  const vectorize = makeFakeVectorize();
  const e = { ...env, AI: fakeAi.ai, VECTORIZE: vectorize as unknown as Vectorize, ...extra } as unknown as Env;
  return { env: e, aiCalls: fakeAi.calls, vectorize };
}

// ---------- fixtures ----------

let seq = 0;
async function seedUser(prefix: string) {
  const n = ++seq;
  const userId = `${prefix}_user_${n}`;
  const keyId = (`${n}`.padStart(4, "0") + "aabbccddeeff00112233").slice(0, 20);
  const secret = `${keyId}000000000000`;
  await env.DB.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)")
    .bind(userId, "Semantic", `${userId}@test.com`, Date.now())
    .run();
  await env.DB.prepare("INSERT INTO api_keys (id, user_id, key_id, secret_hash, name, scope, created_at) VALUES (?, ?, ?, ?, ?, 'fullaccess', ?)")
    .bind(`ak_${userId}`, userId, keyId, await sha256Hex(secret), "k", Date.now())
    .run();
  return { userId, apiKey: `ak2_${keyId}_${secret}` };
}

async function seedBookmark(userId: string, id: string, title: string, opts: { description?: string; tags?: string[] } = {}) {
  const url = `https://example.com/${id}`;
  await env.DB.prepare("INSERT INTO bookmarks (id, user_id, canonical_url, title, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, userId, url, title, Date.now() + seq)
    .run();
  await env.DB.prepare("INSERT INTO bookmark_links (id, url, description) VALUES (?, ?, ?)")
    .bind(id, url, opts.description ?? null)
    .run();
  for (const name of opts.tags ?? []) {
    const tagId = `${id}_${name}`;
    await env.DB.prepare("INSERT INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)").bind(tagId, userId, name, Date.now()).run();
    await env.DB.prepare("INSERT INTO bookmark_tags (bookmark_id, tag_id, attached_by, attached_at) VALUES (?, ?, 'ai', ?)")
      .bind(id, tagId, Date.now())
      .run();
  }
}

async function caller(e: Env, apiKey: string, lang?: string) {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  if (lang) headers["Accept-Language"] = lang;
  const ctx = await createContext({ env: e, req: new Request("https://example.com/", { headers }), executionCtx: {} as ExecutionContext });
  return appRouter.createCaller(ctx);
}

// ---------- tests ----------

describe("bookmarkEmbeddingText", () => {
  it("joins the descriptive fields, skips empty ones, keeps the URL last", () => {
    expect(
      bookmarkEmbeddingText({
        title: " Sourdough guide ",
        url: "https://example.com/bread",
        description: "",
        summary: "How to bake bread",
        note: null,
        tags: ["baking", "面包"],
      }),
    ).toBe("Sourdough guide\nHow to bake bread\nbaking, 面包\nhttps://example.com/bread");
  });
});

describe("filterRelevant", () => {
  // Real bge-m3 scores measured on two bookmarks: a burger bun recipe and Genially.
  const scores = (bun: number, genially: number) => [
    { id: "bun", score: bun },
    { id: "genially", score: genially },
  ];
  const ids = (m: { id: string }[]) => m.map((x) => x.id);
  it("keeps only the clearly relevant matches", () => {
    expect(ids(filterRelevant(scores(0.495, 0.337)))).toEqual(["bun"]); // "bun"
    expect(ids(filterRelevant(scores(0.525, 0.44)))).toEqual(["bun"]); // "cooking"
    expect(ids(filterRelevant(scores(0.345, 0.669)))).toEqual(["genially"]); // "interactive learning"
    expect(ids(filterRelevant(scores(0.423, 0.289)))).toEqual(["bun"]); // "面包"
  });
  it("returns nothing for unrelated queries", () => {
    expect(filterRelevant(scores(0.334, 0.357))).toEqual([]); // "car repair"
    expect(filterRelevant(scores(0.329, 0.362))).toEqual([]); // "xyz"
    expect(filterRelevant([])).toEqual([]);
  });
  it("keeps several matches that are close to the best one", () => {
    expect(ids(filterRelevant([{ id: "a", score: 0.6 }, { id: "b", score: 0.55 }, { id: "c", score: 0.45 }]))).toEqual(["a", "b"]);
  });
});

describe("syncEmbeddings", () => {
  it("embeds new bookmarks, skips unchanged ones, re-embeds edited ones", async () => {
    const { env: e, aiCalls, vectorize } = semanticEnv();
    const { userId } = await seedUser("sync");
    await seedBookmark(userId, "sync_a", "Sourdough bread recipe", { tags: ["baking"] });
    await seedBookmark(userId, "sync_b", "Rust async runtime internals");

    const first = await syncEmbeddings(e, env.DB, await loadIndexDocs(env.DB, userId));
    expect(first).toEqual({ embedded: 2, upToDate: 0, remaining: 0 });
    expect(aiCalls.every((c) => c.model === EMBEDDING_MODEL)).toBe(true);
    expect(vectorize.store.get("sync_a")?.metadata).toEqual({ userId });

    const second = await syncEmbeddings(e, env.DB, await loadIndexDocs(env.DB, userId));
    expect(second).toEqual({ embedded: 0, upToDate: 2, remaining: 0 });

    await env.DB.prepare("UPDATE bookmarks SET title = ? WHERE id = ?").bind("Rye bread recipe", "sync_a").run();
    const third = await syncEmbeddings(e, env.DB, await loadIndexDocs(env.DB, userId));
    expect(third).toEqual({ embedded: 1, upToDate: 1, remaining: 0 });
  });

  it("respects maxEmbed and reports what is left", async () => {
    const { env: e } = semanticEnv();
    const { userId } = await seedUser("max");
    for (let i = 0; i < 5; i++) await seedBookmark(userId, `max_${i}`, `Bookmark number ${i}`);
    const r = await syncEmbeddings(e, env.DB, await loadIndexDocs(env.DB, userId), { maxEmbed: 3 });
    expect(r).toEqual({ embedded: 3, upToDate: 0, remaining: 2 });
  });

  it("does nothing without a Vectorize binding", async () => {
    const { userId } = await seedUser("novec");
    await seedBookmark(userId, "novec_a", "Anything");
    const r = await syncEmbeddings({ AI: makeFakeAi().ai }, env.DB, await loadIndexDocs(env.DB, userId));
    expect(r).toEqual({ embedded: 0, upToDate: 0, remaining: 0 });
  });

  it("indexBookmarkQuietly swallows Workers AI failures", async () => {
    const { userId } = await seedUser("quiet");
    await seedBookmark(userId, "quiet_a", "Will fail");
    const broken = { AI: { run: async () => { throw new Error("AI down"); } } as unknown as Ai, VECTORIZE: makeFakeVectorize() as unknown as Vectorize };
    await expect(indexBookmarkQuietly(broken, env.DB, "quiet_a")).resolves.toBeUndefined();
    const row = await env.DB.prepare("SELECT 1 FROM bookmark_embeddings WHERE bookmark_id = ?").bind("quiet_a").first();
    expect(row).toBeNull();
  });
});

describe("semanticSearch router", () => {
  it("ranks the user's own bookmarks by meaning and never returns other users'", async () => {
    const { env: e } = semanticEnv();
    const alice = await seedUser("alice");
    const bob = await seedUser("bob");
    await seedBookmark(alice.userId, "alice_bread", "Sourdough bread recipe", { description: "bake bread at home" });
    await seedBookmark(alice.userId, "alice_rust", "Rust async runtime internals");
    await seedBookmark(bob.userId, "bob_bread", "Bread baking for beginners");
    await indexBookmarkQuietly(e, env.DB, "alice_bread");
    await indexBookmarkQuietly(e, env.DB, "alice_rust");
    await indexBookmarkQuietly(e, env.DB, "bob_bread");

    const c = await caller(e, alice.apiKey);
    const { results } = await c.semanticSearch.query({ text: "how to bake bread at home" });
    expect(results.map((r) => r.bookmark.id)).toEqual(["alice_bread"]); // the unrelated one is cut off
    expect(results[0]!.score).toBeGreaterThan(0.4);
    expect(results[0]!.bookmark.content).toMatchObject({ type: "link", url: "https://example.com/alice_bread" });
  });

  it("keyword matches are included even before the bookmark is indexed, and only the user's own", async () => {
    const { env: e } = semanticEnv();
    const carol = await seedUser("carol");
    const dave = await seedUser("dave");
    await seedBookmark(carol.userId, "carol_bun", "Burger bun recipe", { tags: ["烘焙"] });
    await seedBookmark(carol.userId, "carol_other", "Interactive courses");
    await seedBookmark(dave.userId, "dave_bun", "Bun maintenance guide");
    // nothing indexed: only the keyword search can find these
    const c = await caller(e, carol.apiKey);
    expect((await c.semanticSearch.query({ text: "BUN" })).results.map((r) => r.bookmark.id)).toEqual(["carol_bun"]);
    expect((await c.semanticSearch.query({ text: "BUN" })).results[0]!.score).toBeNull();
    expect((await c.semanticSearch.query({ text: "烘焙" })).results.map((r) => r.bookmark.id)).toEqual(["carol_bun"]);
    // LIKE wildcards in the query are literal
    // matches must start at a word boundary for Latin text: "urger" is inside "Burger"
    expect((await c.semanticSearch.query({ text: "urger" })).results).toEqual([]);
    expect((await c.semanticSearch.query({ text: "recipe" })).results.map((r) => r.bookmark.id)).toEqual(["carol_bun"]);
    // (as wildcards, "b%n" and "b_n" would match "bun")
    expect((await c.semanticSearch.query({ text: "b%n" })).results).toEqual([]);
    expect((await c.semanticSearch.query({ text: "b_n" })).results).toEqual([]);
  });

  it("drops index entries whose bookmark was deleted", async () => {
    const { env: e, vectorize } = semanticEnv();
    const u = await seedUser("del");
    await seedBookmark(u.userId, "del_a", "Gardening tomatoes");
    await indexBookmarkQuietly(e, env.DB, "del_a");
    // Simulate a stale vector: the bookmark row is gone but the vector remains.
    await env.DB.prepare("DELETE FROM bookmark_links WHERE id = ?").bind("del_a").run();
    await env.DB.prepare("DELETE FROM bookmark_embeddings WHERE bookmark_id = ?").bind("del_a").run();
    await env.DB.prepare("DELETE FROM bookmarks WHERE id = ?").bind("del_a").run();
    expect(vectorize.store.has("del_a")).toBe(true);
    const { results } = await (await caller(e, u.apiKey)).semanticSearch.query({ text: "tomatoes" });
    expect(results).toEqual([]);
  });

  it("deleteBookmark removes the vector and the tracking row", async () => {
    const { env: e, vectorize } = semanticEnv();
    const u = await seedUser("delete");
    await seedBookmark(u.userId, "delete_a", "Mountain hiking trails");
    await indexBookmarkQuietly(e, env.DB, "delete_a");
    expect(vectorize.store.has("delete_a")).toBe(true);
    await (await caller(e, u.apiKey)).bookmarks.deleteBookmark({ bookmarkId: "delete_a" });
    expect(vectorize.store.has("delete_a")).toBe(false);
    expect(await env.DB.prepare("SELECT 1 FROM bookmark_embeddings WHERE bookmark_id = ?").bind("delete_a").first()).toBeNull();
  });

  it("status reports availability and index coverage", async () => {
    const { env: e } = semanticEnv();
    const u = await seedUser("status");
    await seedBookmark(u.userId, "status_a", "One");
    await seedBookmark(u.userId, "status_b", "Two");
    await indexBookmarkQuietly(e, env.DB, "status_a");
    expect(await (await caller(e, u.apiKey)).semanticSearch.status()).toEqual({
      available: true,
      model: EMBEDDING_MODEL,
      indexed: 1,
      total: 2,
    });
    const plain = { ...env } as unknown as Env; // no VECTORIZE binding
    expect(await (await caller(plain, u.apiKey)).semanticSearch.status()).toMatchObject({ available: false, model: null });
  });

  it("without a Vectorize binding, query and the embed job are refused in the caller's language", async () => {
    const plain = { ...env } as unknown as Env;
    const u = await seedUser("unavail");
    await expect((await caller(plain, u.apiKey)).semanticSearch.query({ text: "x" })).rejects.toThrow(
      "Semantic search is not set up on this server",
    );
    await expect((await caller(plain, u.apiKey)).imports.startMaintenanceJob({ kind: "embed" })).rejects.toThrow(
      "Semantic search is not set up on this server",
    );
  });
});

describe("embed maintenance job", () => {
  function batchFor(body: unknown) {
    const outcome: { acked: boolean; retried?: { delaySeconds?: number } } = { acked: false };
    const batch = {
      queue: "karaclone-test-import",
      messages: [
        {
          id: "m1",
          attempts: 1,
          body,
          ack: () => { outcome.acked = true; },
          retry: (o: { delaySeconds?: number }) => { outcome.retried = o; },
        },
      ],
    } as unknown as MessageBatch<unknown>;
    return { batch, outcome };
  }

  it("indexes everything across continuation runs, then succeeds", async () => {
    const sent: unknown[] = [];
    const { env: e, vectorize } = semanticEnv({ IMPORT_QUEUE: { send: async (m: unknown) => { sent.push(m); } } });
    const u = await seedUser("job");
    for (let i = 0; i < 130; i++) await seedBookmark(u.userId, `job_${i}`, `Note about topic ${i}`);

    const job = await (await caller(e, u.apiKey)).imports.startMaintenanceJob({ kind: "embed" });
    expect(job.kind).toBe("embed");
    const message = sent.pop();
    expect(message).toMatchObject({ jobId: job.id, kind: "embed" });

    // Run 1: 100 per run → re-enqueues itself.
    const run1 = batchFor(message);
    await handleImportBatch(env.DB, run1.batch, e);
    expect(run1.outcome.acked).toBe(true);
    expect(sent).toHaveLength(1);
    let row = await env.DB.prepare("SELECT status, total, imported FROM import_jobs WHERE id = ?").bind(job.id).first();
    expect(row).toEqual({ status: "running", total: 130, imported: 100 });

    // Run 2: finishes the rest.
    const run2 = batchFor(sent.pop());
    await handleImportBatch(env.DB, run2.batch, e);
    row = await env.DB.prepare("SELECT status, total, imported FROM import_jobs WHERE id = ?").bind(job.id).first();
    expect(row).toEqual({ status: "success", total: 130, imported: 130 });
    expect(sent).toHaveLength(0);
    expect([...vectorize.store.keys()].filter((k) => k.startsWith("job_"))).toHaveLength(130);

    const listed = await (await caller(e, u.apiKey)).imports.listImportJobs();
    expect(listed.find((j) => j.id === job.id)).toMatchObject({ kind: "embed", status: "success", imported: 130 });
  });

  it("a Workers AI failure goes through the normal retry policy, and the retry resumes", async () => {
    const sent: unknown[] = [];
    const u = await seedUser("jobfail");
    await seedBookmark(u.userId, "jobfail_a", "Alpha");
    const good = semanticEnv({ IMPORT_QUEUE: { send: async (m: unknown) => { sent.push(m); } } });
    const job = await (await caller(good.env, u.apiKey)).imports.startMaintenanceJob({ kind: "embed" });
    const message = sent.pop();

    const broken = { ...good.env, AI: { run: async () => { throw new Error("AI down"); } } } as unknown as Env;
    const run1 = batchFor(message);
    await handleImportBatch(env.DB, run1.batch, broken);
    expect(run1.outcome.retried?.delaySeconds).toBe(30);

    const run2 = batchFor(message);
    await handleImportBatch(env.DB, run2.batch, good.env);
    const row = await env.DB.prepare("SELECT status, imported, error FROM import_jobs WHERE id = ?").bind(job.id).first();
    expect(row).toEqual({ status: "success", imported: 1, error: null });
  });

  it("retrying a failed maintenance job keeps its kind", async () => {
    const sent: unknown[] = [];
    const { env: e } = semanticEnv({ IMPORT_QUEUE: { send: async (m: unknown) => { sent.push(m); } } });
    const u = await seedUser("retrykind");
    const job = await (await caller(e, u.apiKey)).imports.startMaintenanceJob({ kind: "embed" });
    sent.length = 0;
    await env.DB.prepare("UPDATE import_jobs SET status = 'failed' WHERE id = ?").bind(job.id).run();
    await (await caller(e, u.apiKey)).imports.retryImportJob({ jobId: job.id });
    expect(sent[0]).toMatchObject({ jobId: job.id, kind: "embed" });
  });
});
