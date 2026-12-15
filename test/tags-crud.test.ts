// tags.get / create / update / delete / deleteUnused / merge (spec §8.5.1), with
// Karakeep's wire shapes and error codes.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { sha256Hex } from "../src/auth/api-key";

let seq = 0;
async function seedUser(prefix: string) {
  const n = ++seq;
  const userId = `tc_${prefix}_${n}`;
  const keyId = (`7${n}`.padStart(4, "0") + "0123456789abcdef0123").slice(0, 20);
  const secret = `${keyId}222222222222`;
  await env.DB.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)").bind(userId, "T", `${userId}@test.com`, Date.now()).run();
  await env.DB.prepare("INSERT INTO api_keys (id, user_id, key_id, secret_hash, name, scope, created_at) VALUES (?, ?, ?, ?, ?, 'fullaccess', ?)")
    .bind(`ak_${userId}`, userId, keyId, await sha256Hex(secret), "k", Date.now())
    .run();
  const ctx = await createContext({
    env: env as unknown as Env,
    req: new Request("https://example.com/", { headers: { Authorization: `Bearer ak2_${keyId}_${secret}`, "Accept-Language": "en" } }),
    executionCtx: { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  });
  return { userId, apiKey: `ak2_${keyId}_${secret}`, c: appRouter.createCaller(ctx) };
}

async function seedBookmark(userId: string, id: string) {
  await env.DB.prepare("INSERT INTO bookmarks (id, user_id, canonical_url, title, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, userId, `https://example.com/${id}`, id, Date.now())
    .run();
}
async function link(bookmarkId: string, tagId: string, by: "ai" | "human") {
  await env.DB.prepare("INSERT INTO bookmark_tags (bookmark_id, tag_id, attached_by, attached_at) VALUES (?, ?, ?, ?)").bind(bookmarkId, tagId, by, Date.now()).run();
}
async function linksOf(bookmarkId: string) {
  const r = await env.DB.prepare("SELECT t.name, bt.attached_by FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = ? ORDER BY t.name")
    .bind(bookmarkId)
    .all<{ name: string; attached_by: string }>();
  return r.results.map((x) => `${x.name}:${x.attached_by}`);
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof TRPCError ? `${e.code}: ${e.message}` : String(e);
  }
}

describe("tags CRUD", () => {
  it("create normalizes the name and refuses duplicates", async () => {
    const { c } = await seedUser("create");
    const tag = await c.tags.create({ name: "  ##Reading list " });
    expect(tag).toEqual({ id: expect.any(String), name: "Reading list" });
    expect(await code(c.tags.create({ name: "Reading list" }))).toBe("BAD_REQUEST: Tag name already exists for this user.");
    expect(await code(c.tags.create({ name: " # " }))).toMatch(/^BAD_REQUEST/);
  });

  it("get returns counts by attachment type; other users' tags are forbidden", async () => {
    const a = await seedUser("get");
    const b = await seedUser("get_other");
    const tag = await a.c.tags.create({ name: "docs" });
    await seedBookmark(a.userId, "tc_get_1");
    await seedBookmark(a.userId, "tc_get_2");
    await link("tc_get_1", tag.id, "ai");
    await link("tc_get_2", tag.id, "human");
    expect(await a.c.tags.get({ tagId: tag.id })).toEqual({
      id: tag.id,
      name: "docs",
      numBookmarks: 2,
      numBookmarksByAttachedType: { ai: 1, human: 1 },
    });
    expect(await code(b.c.tags.get({ tagId: tag.id }))).toBe("FORBIDDEN: User is not allowed to access resource");
    expect(await code(a.c.tags.get({ tagId: "nope" }))).toBe("NOT_FOUND: Tag not found");
  });

  it("update renames, keeps links, and refuses a name that already exists", async () => {
    const { userId, c } = await seedUser("update");
    const tag = await c.tags.create({ name: "jS" });
    await c.tags.create({ name: "python" });
    await seedBookmark(userId, "tc_up_1");
    await link("tc_up_1", tag.id, "ai");
    expect(await c.tags.update({ tagId: tag.id, name: "JavaScript" })).toEqual({ id: tag.id, name: "JavaScript" });
    expect(await linksOf("tc_up_1")).toEqual(["JavaScript:ai"]);
    expect(await c.tags.update({ tagId: tag.id })).toEqual({ id: tag.id, name: "JavaScript" }); // no name → no-op
    expect(await code(c.tags.update({ tagId: tag.id, name: "python" }))).toBe(
      "BAD_REQUEST: Tag name already exists. You might want to consider a merge instead.",
    );
  });

  it("delete removes the tag and its links but not the bookmarks", async () => {
    const { userId, c } = await seedUser("delete");
    const tag = await c.tags.create({ name: "temp" });
    await seedBookmark(userId, "tc_del_1");
    await link("tc_del_1", tag.id, "human");
    expect(await c.tags.delete({ tagId: tag.id })).toBeUndefined();
    expect(await linksOf("tc_del_1")).toEqual([]);
    expect(await env.DB.prepare("SELECT 1 FROM bookmarks WHERE id = 'tc_del_1'").first()).not.toBeNull();
    expect(await code(c.tags.delete({ tagId: tag.id }))).toBe("NOT_FOUND: Tag not found");
  });

  it("deleteUnused removes only this user's tags without bookmarks", async () => {
    const a = await seedUser("unused");
    const b = await seedUser("unused_other");
    const used = await a.c.tags.create({ name: "used" });
    await a.c.tags.create({ name: "empty1" });
    await a.c.tags.create({ name: "empty2" });
    await b.c.tags.create({ name: "someone elses" });
    await seedBookmark(a.userId, "tc_un_1");
    await link("tc_un_1", used.id, "ai");
    expect(await a.c.tags.deleteUnused()).toEqual({ deletedTags: 2 });
    expect((await a.c.tags.list({ sortBy: "name" })).tags.map((t) => t.name)).toEqual(["used"]);
    expect((await b.c.tags.list({ sortBy: "name" })).tags.map((t) => t.name)).toEqual(["someone elses"]);
  });

  it("merge moves links into the target; human attachment wins; sources are deleted", async () => {
    const { userId, c } = await seedUser("merge");
    const ml = await c.tags.create({ name: "machine learning" });
    const ml2 = await c.tags.create({ name: "ML" });
    const ml3 = await c.tags.create({ name: "machine-learning" });
    await seedBookmark(userId, "tc_m_1"); // ML(human) + machine-learning(ai) → one human link
    await seedBookmark(userId, "tc_m_2"); // machine learning(ai) + ML(human) → upgraded to human
    await seedBookmark(userId, "tc_m_3"); // machine-learning(ai) only → ai link
    await link("tc_m_1", ml2.id, "human");
    await link("tc_m_1", ml3.id, "ai");
    await link("tc_m_2", ml.id, "ai");
    await link("tc_m_2", ml2.id, "human");
    await link("tc_m_3", ml3.id, "ai");
    expect(await c.tags.merge({ intoTagId: ml.id, fromTagIds: [ml2.id, ml3.id] })).toEqual({
      mergedIntoTagId: ml.id,
      deletedTags: [ml2.id, ml3.id],
    });
    expect(await linksOf("tc_m_1")).toEqual(["machine learning:human"]);
    expect(await linksOf("tc_m_2")).toEqual(["machine learning:human"]);
    expect(await linksOf("tc_m_3")).toEqual(["machine learning:ai"]);
    expect(await c.tags.get({ tagId: ml.id })).toMatchObject({ numBookmarks: 3, numBookmarksByAttachedType: { ai: 1, human: 2 } });
    const left = (await c.tags.list({ sortBy: "name" })).tags.map((t) => t.name);
    expect(left).toEqual(["machine learning"]);
  });

  it("merge validates its input", async () => {
    const a = await seedUser("mergeval");
    const b = await seedUser("mergeval_other");
    const x = await a.c.tags.create({ name: "x" });
    const theirs = await b.c.tags.create({ name: "y" });
    expect(await code(a.c.tags.merge({ intoTagId: x.id, fromTagIds: [] }))).toBe("BAD_REQUEST: No tags provided");
    expect(await code(a.c.tags.merge({ intoTagId: x.id, fromTagIds: [x.id] }))).toBe("BAD_REQUEST: Cannot merge tag into itself");
    expect(await code(a.c.tags.merge({ intoTagId: x.id, fromTagIds: ["missing"] }))).toBe("NOT_FOUND: One or more tags not found");
    expect(await code(a.c.tags.merge({ intoTagId: x.id, fromTagIds: [theirs.id] }))).toBe("FORBIDDEN: User is not allowed to access resource");
  });

  it("errors are localized for the dashboard, with Karakeep's HTTP status", async () => {
    const { apiKey } = await seedUser("zh");
    const { SELF } = await import("cloudflare:test");
    const res = await SELF.fetch(
      "https://example.com/api/trpc/tags.get?batch=1&input=" + encodeURIComponent(JSON.stringify({ 0: { json: { tagId: "missing" } } })),
      { headers: { Authorization: `Bearer ${apiKey}`, "Accept-Language": "zh-CN" } },
    );
    expect(res.status).toBe(404);
    const [item] = (await res.json()) as [{ error: { json: { message: string; data: { code: string } } } }];
    expect(item.error.json.message).toBe("标签不存在");
    expect(item.error.json.data.code).toBe("NOT_FOUND");
  });
});
