// bookmarks.searchBookmarks (the official clients' search) and the "previews" job that
// fills in content.imageUrl (the mobile app's thumbnail).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { sha256Hex } from "../src/auth/api-key";
import { parseQuery } from "../src/search/app-search";
import { handleImportBatch } from "../src/queue/import-consumer";

let seq = 0;
async function seedUser(prefix: string) {
  const n = ++seq;
  const userId = `sb_${prefix}_${n}`;
  const keyId = (`9${n}`.padStart(4, "0") + "ab12cd34ef56ab78cd90").slice(0, 20);
  const secret = `${keyId}555555555555`;
  await env.DB.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)").bind(userId, "S", `${userId}@test.com`, Date.now()).run();
  await env.DB.prepare("INSERT INTO api_keys (id, user_id, key_id, secret_hash, name, scope, created_at) VALUES (?, ?, ?, ?, ?, 'fullaccess', ?)")
    .bind(`ak_${userId}`, userId, keyId, await sha256Hex(secret), "k", Date.now())
    .run();
  const sent: Record<string, unknown>[] = [];
  const e = { ...env, IMPORT_QUEUE: { send: async (b: Record<string, unknown>) => { sent.push(b); } } } as unknown as Env;
  const ctx = await createContext({
    env: e,
    req: new Request("https://example.com/", { headers: { Authorization: `Bearer ak2_${keyId}_${secret}` } }),
    executionCtx: { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  });
  return { userId, c: appRouter.createCaller(ctx), e, sent };
}

type Seed = { id: string; title: string; url: string; created: number; description?: string; fav?: boolean; archived?: boolean; tags?: string[]; image?: string };
async function seed(userId: string, items: Seed[]) {
  for (const it of items) {
    const id = `${userId}_${it.id}`;
    await env.DB.prepare("INSERT INTO bookmarks (id, user_id, canonical_url, title, favourited, archived, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, userId, it.url, it.title, it.fav ? 1 : 0, it.archived ? 1 : 0, it.created)
      .run();
    await env.DB.prepare("INSERT INTO bookmark_links (id, url, title, description, image_url) VALUES (?, ?, ?, ?, ?)")
      .bind(id, it.url, it.title, it.description ?? null, it.image ?? null)
      .run();
    for (const name of it.tags ?? []) {
      await env.DB.prepare("INSERT OR IGNORE INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, 1)").bind(`${userId}_t_${name}`, userId, name).run();
      await env.DB.prepare("INSERT INTO bookmark_tags (bookmark_id, tag_id, attached_by, attached_at) VALUES (?, ?, 'ai', 1)").bind(id, `${userId}_t_${name}`).run();
    }
  }
}

const DAY = 86_400_000;
const T0 = Date.parse("2025-01-10T12:00:00Z");
const LIBRARY: Seed[] = [
  { id: "bread", title: "Sourdough bread at home", url: "https://bake.example/sourdough", created: T0, tags: ["Baking", "to read"], image: "https://bake.example/loaf.jpg" },
  { id: "mixer", title: "KitchenAid mixer review", url: "https://kitchen.example/kitchenaid", created: T0 + DAY, description: "Stand mixers compared" },
  { id: "ai", title: "Notes on machine learning", url: "https://ml.example/notes", created: T0 + 2 * DAY, description: "An AI primer", fav: true, tags: ["AI"] },
  { id: "old", title: "Archived recipe for bread rolls", url: "https://bake.example/rolls", created: T0 - 30 * DAY, archived: true, tags: ["Baking"] },
];
const titles = (r: { bookmarks: { title?: string | null }[] }) => r.bookmarks.map((b) => b.title);

describe("bookmarks.searchBookmarks", () => {
  it("finds words in title, description and tags, at word starts, best match first", async () => {
    const { userId, c } = await seedUser("words");
    await seed(userId, LIBRARY);
    // both match "bread" in the title (same score), so the newer one comes first
    expect(titles(await c.bookmarks.searchBookmarks({ text: "bread" }))).toEqual(["Sourdough bread at home", "Archived recipe for bread rolls"]);
    expect(titles(await c.bookmarks.searchBookmarks({ text: "ai" }))).toEqual(["Notes on machine learning"]); // not "KitchenAid"
    expect(titles(await c.bookmarks.searchBookmarks({ text: "mixers compared" }))).toEqual(["KitchenAid mixer review"]); // all words, any field
    expect(titles(await c.bookmarks.searchBookmarks({ text: '"bread rolls"' }))).toEqual(["Archived recipe for bread rolls"]);
    expect(titles(await c.bookmarks.searchBookmarks({ text: "baking" }))).toEqual(["Sourdough bread at home", "Archived recipe for bread rolls"]);
    expect((await c.bookmarks.searchBookmarks({ text: "nothing-like-this" })).bookmarks).toEqual([]);
  });

  it("supports #tag, is:fav, is:archived, url:, after:/before: and negation", async () => {
    const { userId, c } = await seedUser("quals");
    await seed(userId, LIBRARY);
    expect(titles(await c.bookmarks.searchBookmarks({ text: '#"to read"' }))).toEqual(["Sourdough bread at home"]);
    expect(titles(await c.bookmarks.searchBookmarks({ text: "#baking -is:archived" }))).toEqual(["Sourdough bread at home"]);
    expect(titles(await c.bookmarks.searchBookmarks({ text: "is:fav" }))).toEqual(["Notes on machine learning"]);
    expect(titles(await c.bookmarks.searchBookmarks({ text: "url:bake.example -#\"to read\"" }))).toEqual(["Archived recipe for bread rolls"]);
    expect(titles(await c.bookmarks.searchBookmarks({ text: "after:2025-01-11 before:2025-01-11" }))).toEqual(["KitchenAid mixer review"]);
    expect(titles(await c.bookmarks.searchBookmarks({ text: "bread and home", sortOrder: "desc" }))).toEqual(["Sourdough bread at home"]);
  });

  it("pages with a { ver: 1, offset } cursor, sorts by date on request, and returns thumbnails", async () => {
    const { userId, c } = await seedUser("page");
    await seed(userId, LIBRARY);
    const p1 = await c.bookmarks.searchBookmarks({ text: "url:example", limit: 3, sortOrder: "asc" });
    expect(titles(p1)).toEqual(["Archived recipe for bread rolls", "Sourdough bread at home", "KitchenAid mixer review"]);
    expect(p1.nextCursor).toEqual({ ver: 1, offset: 3 });
    const p2 = await c.bookmarks.searchBookmarks({ text: "url:example", limit: 3, sortOrder: "asc", cursor: p1.nextCursor });
    expect(titles(p2)).toEqual(["Notes on machine learning"]);
    expect(p2.nextCursor).toBeNull();
    const bread = p1.bookmarks[1]!;
    expect(bread.content).toMatchObject({ type: "link", imageUrl: "https://bake.example/loaf.jpg" });
    expect(bread.tags.map((t) => t.name).sort()).toEqual(["Baking", "to read"]);
  });

  it("refuses semantic modes, like upstream with semantic search off; other users' bookmarks never match", async () => {
    const a = await seedUser("mode");
    const b = await seedUser("mode_other");
    await seed(a.userId, LIBRARY);
    await expect(a.c.bookmarks.searchBookmarks({ text: "bread", searchMode: "semantic" })).rejects.toBeInstanceOf(TRPCError);
    expect((await b.c.bookmarks.searchBookmarks({ text: "bread" })).bookmarks).toEqual([]);
  });

  it("parses the query language", () => {
    expect(parseQuery('#ml -#"to read" is:fav -is:archived url:x.com after:2025-01-01 hello "two words" or')).toEqual({
      text: ["hello", "two words"],
      tags: [{ name: "ml", neg: false }, { name: "to read", neg: true }],
      fav: true,
      archived: false,
      urls: [{ part: "x.com", neg: false }],
      after: Date.parse("2025-01-01T00:00:00Z"),
    });
  });
});

describe("getBookmark detail", () => {
  it("returns description, favicon and preview image", async () => {
    const { userId, c } = await seedUser("detail");
    await seed(userId, [{ id: "d", title: "Detail", url: "https://d.example/", created: T0, description: "Desc", image: "https://d.example/i.png" }]);
    const bm = await c.bookmarks.getBookmark({ bookmarkId: `${userId}_d` });
    expect(bm.content).toMatchObject({ description: "Desc", imageUrl: "https://d.example/i.png" });
  });
});

describe("previews job", () => {
  it("fills in preview images (and empty descriptions) without touching titles, across runs", async () => {
    const { userId, c, e, sent } = await seedUser("previews");
    await seed(userId, [
      { id: "p1", title: "Mine", url: "https://p.example/1", created: T0 },
      { id: "p2", title: "Has desc", url: "https://p.example/2", created: T0 + 1, description: "Keep me" },
      { id: "p3", title: "Offline", url: "https://unreachable.example/3", created: T0 + 2 },
    ]);
    const fetchImpl = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("unreachable")) throw new Error("down");
      return new Response(`<html><head><title>Other</title><meta property="og:image" content="${u}/img.png"><meta name="description" content="Fetched"></head></html>`, {
        headers: { "content-type": "text/html" },
      });
    }) as typeof fetch;
    const job = await c.imports.startMaintenanceJob({ kind: "previews" });
    const run = async () => {
      const body = sent.shift()!;
      const batch = { queue: "karaclone-test-import", messages: [{ id: "m", attempts: 1, body, ack: () => {}, retry: () => {} }] } as unknown as MessageBatch<unknown>;
      await handleImportBatch(env.DB, batch, e, { fetchImpl });
    };
    await run(); // 3 bookmarks, 5 per run → done in one
    expect(sent).toHaveLength(0);
    const row = await env.DB.prepare("SELECT status, total, imported, failed FROM import_jobs WHERE id = ?").bind(job.id).first();
    expect(row).toEqual({ status: "success", total: 3, imported: 2, failed: 1 });
    const links = await env.DB.prepare("SELECT b.title, l.description, l.image_url FROM bookmarks b JOIN bookmark_links l ON l.id = b.id WHERE b.user_id = ? ORDER BY b.created_at")
      .bind(userId)
      .all();
    expect(links.results).toEqual([
      { title: "Mine", description: "Fetched", image_url: "https://p.example/1/img.png" },
      { title: "Has desc", description: "Keep me", image_url: "https://p.example/2/img.png" },
      { title: "Offline", description: null, image_url: null },
    ]);
  });
});
