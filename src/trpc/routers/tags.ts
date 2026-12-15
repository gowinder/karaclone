import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../base.js";
import type { Context } from "../context.js";
import { LocalizedError } from "../../i18n/server.js";
import { loadIndexDocs, syncEmbeddings } from "../../search/semantic.js";

// Wire shapes follow Karakeep's tags router at the pinned commit (spec §8.5.1): only the
// protocol is reproduced. Errors carry Karakeep's codes; their message is localized
// (the cause is a LocalizedError, translated by the errorFormatter).
function tagError(code: "BAD_REQUEST" | "NOT_FOUND" | "FORBIDDEN", key: string): TRPCError {
  const cause = new LocalizedError(key);
  return new TRPCError({ code, message: cause.message, cause });
}

/** Karakeep's tag-name rule: strip leading "#", trim, must not be empty. */
const zTagName = z
  .string()
  .transform((s) => s.trim().replace(/^#+/, "").trim())
  .pipe(z.string().min(1).max(100));

const zTagBasicSchema = z.object({ id: z.string(), name: z.string() });

type TagRow = { id: string; user_id: string; name: string };

async function ownedTag(db: D1Database, userId: string, tagId: string): Promise<TagRow> {
  const tag = await db.prepare("SELECT id, user_id, name FROM tags WHERE id = ?").bind(tagId).first<TagRow>();
  if (!tag) throw tagError("NOT_FOUND", "server.tags.notFound");
  if (tag.user_id !== userId) throw tagError("FORBIDDEN", "server.tags.forbidden");
  return tag;
}

async function tagStats(db: D1Database, tagId: string) {
  const r = await db
    .prepare(
      `SELECT t.id, t.name,
         (SELECT COUNT(*) FROM bookmark_tags bt WHERE bt.tag_id = t.id) AS total,
         (SELECT COUNT(*) FROM bookmark_tags bt WHERE bt.tag_id = t.id AND bt.attached_by = 'ai') AS num_ai,
         (SELECT COUNT(*) FROM bookmark_tags bt WHERE bt.tag_id = t.id AND bt.attached_by = 'human') AS num_human
       FROM tags t WHERE t.id = ?`,
    )
    .bind(tagId)
    .first<{ id: string; name: string; total: number; num_ai: number; num_human: number }>();
  if (!r) throw tagError("NOT_FOUND", "server.tags.notFound");
  return { id: r.id, name: r.name, numBookmarks: r.total, numBookmarksByAttachedType: { ai: r.num_ai, human: r.num_human } };
}

async function bookmarksWithTags(db: D1Database, tagIds: string[]): Promise<string[]> {
  if (tagIds.length === 0) return [];
  const rows = await db
    .prepare(`SELECT DISTINCT bookmark_id FROM bookmark_tags WHERE tag_id IN (${tagIds.map(() => "?").join(",")})`)
    .bind(...tagIds)
    .all<{ bookmark_id: string }>();
  return (rows.results ?? []).map((r) => r.bookmark_id);
}

/** Tags are part of the semantic-search text: re-embed affected bookmarks after the response. */
const REINDEX_INLINE_MAX = 40;
function reindexLater(ctx: Context & { user: { id: string } }, bookmarkIds: string[]): void {
  if (!ctx.env.VECTORIZE || bookmarkIds.length === 0) return;
  // Large changes are left to Settings → Build search index (it re-embeds by content hash).
  if (bookmarkIds.length > REINDEX_INLINE_MAX) return;
  const work = loadIndexDocs(ctx.env.DB, ctx.user.id, bookmarkIds)
    .then((docs) => syncEmbeddings(ctx.env, ctx.env.DB, docs))
    .catch((err) => console.error(JSON.stringify({ event: "tag_reindex_failed", error: String(err).slice(0, 200) })));
  try {
    ctx.executionCtx.waitUntil(work);
  } catch {
    /* no execution context (e.g. tests): the promise still runs */
  }
}

const zTagListRequestSchema = z.object({
  nameContains: z.string().optional(),
  ids: z.array(z.string()).optional(),
  attachedBy: z.enum(["ai", "human", "none"]).optional(),
  sortBy: z.enum(["name", "usage", "relevance"]).optional().default("usage"),
  cursor: z.object({ page: z.number().int().min(0) }).nullish().default({ page: 0 }),
  limit: z.number().int().min(1).max(100).optional(),
});

const zGetTagResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  numBookmarks: z.number(),
  numBookmarksByAttachedType: z.record(z.enum(["ai", "human"]), z.number()),
});

export const tagsRouter = router({
  list: protectedProcedure
    .input(zTagListRequestSchema)
    .output(
      z.object({
        tags: z.array(zGetTagResponseSchema),
        nextCursor: z.object({ page: z.number().int().min(0) }).nullish(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const userId = ctx.user.id;
      const params: unknown[] = [userId];
      let where = "WHERE t.user_id = ?";
      if (input.nameContains) {
        where += " AND t.name LIKE ?";
        params.push(`%${input.nameContains}%`);
      }
      if (input.ids && input.ids.length > 0) {
        where += ` AND t.id IN (${input.ids.map(() => "?").join(",")})`;
        params.push(...input.ids);
      }
      const limit = input.limit ?? 50;
      const offset = (input.cursor?.page ?? 0) * limit;
      params.push(limit, offset);

      const orderBy =
        input.sortBy === "usage"
          ? "num_bookmarks DESC, t.name ASC"
          : "t.name ASC";

      const rows = await ctx.env.DB.prepare(
        `SELECT t.id, t.name, t.num_bookmarks,
          (SELECT COUNT(*) FROM bookmark_tags bt WHERE bt.tag_id = t.id AND bt.attached_by = 'ai') AS num_ai,
          (SELECT COUNT(*) FROM bookmark_tags bt WHERE bt.tag_id = t.id AND bt.attached_by = 'human') AS num_human
        FROM tags t
        ${where}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?`,
      )
        .bind(...params)
        .all<{ id: string; name: string; num_bookmarks: number; num_ai: number | null; num_human: number | null }>();

      const tags = rows.results.map((r) => ({
        id: r.id,
        name: r.name,
        numBookmarks: r.num_bookmarks,
        numBookmarksByAttachedType: { ai: r.num_ai ?? 0, human: r.num_human ?? 0 },
      }));

      const nextCursor = tags.length === limit ? { page: (input.cursor?.page ?? 0) + 1 } : null;
      return { tags, nextCursor };
    }),

  get: protectedProcedure
    .input(z.object({ tagId: z.string() }))
    .output(zGetTagResponseSchema)
    .query(async ({ input, ctx }) => {
      await ownedTag(ctx.env.DB, ctx.user.id, input.tagId);
      return tagStats(ctx.env.DB, input.tagId);
    }),

  create: protectedProcedure
    .input(z.object({ name: zTagName }))
    .output(zTagBasicSchema)
    .mutation(async ({ input, ctx }) => {
      const id = crypto.randomUUID();
      const res = await ctx.env.DB.prepare("INSERT OR IGNORE INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)")
        .bind(id, ctx.user.id, input.name, Date.now())
        .run();
      if (!res.meta.changes) throw tagError("BAD_REQUEST", "server.tags.exists");
      return { id, name: input.name };
    }),

  update: protectedProcedure
    .input(z.object({ tagId: z.string(), name: zTagName.optional() }))
    .output(zTagBasicSchema)
    .mutation(async ({ input, ctx }) => {
      const tag = await ownedTag(ctx.env.DB, ctx.user.id, input.tagId);
      if (input.name === undefined || input.name === tag.name) return { id: tag.id, name: tag.name };
      const clash = await ctx.env.DB.prepare("SELECT id FROM tags WHERE user_id = ? AND name = ? AND id != ?")
        .bind(ctx.user.id, input.name, tag.id)
        .first();
      if (clash) throw tagError("BAD_REQUEST", "server.tags.renameExists");
      await ctx.env.DB.prepare("UPDATE tags SET name = ? WHERE id = ?").bind(input.name, tag.id).run();
      reindexLater(ctx, await bookmarksWithTags(ctx.env.DB, [tag.id]));
      return { id: tag.id, name: input.name };
    }),

  delete: protectedProcedure
    .input(z.object({ tagId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const tag = await ownedTag(ctx.env.DB, ctx.user.id, input.tagId);
      const affected = await bookmarksWithTags(ctx.env.DB, [tag.id]);
      // bookmark_tags rows go with the tag (ON DELETE CASCADE)
      await ctx.env.DB.prepare("DELETE FROM tags WHERE id = ?").bind(tag.id).run();
      reindexLater(ctx, affected);
    }),

  deleteUnused: protectedProcedure
    .output(z.object({ deletedTags: z.number() }))
    .mutation(async ({ ctx }) => {
      const res = await ctx.env.DB.prepare(
        "DELETE FROM tags WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.tag_id = tags.id)",
      )
        .bind(ctx.user.id)
        .run();
      return { deletedTags: res.meta.changes ?? 0 };
    }),

  merge: protectedProcedure
    .input(z.object({ intoTagId: z.string(), fromTagIds: z.array(z.string()) }))
    .output(z.object({ mergedIntoTagId: z.string(), deletedTags: z.array(z.string()) }))
    .mutation(async ({ input, ctx }) => {
      if (input.fromTagIds.length === 0) throw tagError("BAD_REQUEST", "server.tags.mergeNone");
      if (input.fromTagIds.includes(input.intoTagId)) throw tagError("BAD_REQUEST", "server.tags.mergeSelf");
      const requested = [...new Set([input.intoTagId, ...input.fromTagIds])];
      const rows = await ctx.env.DB.prepare(`SELECT id, user_id FROM tags WHERE id IN (${requested.map(() => "?").join(",")})`)
        .bind(...requested)
        .all<{ id: string; user_id: string }>();
      const found = rows.results ?? [];
      if (found.some((t) => t.user_id !== ctx.user.id)) throw tagError("FORBIDDEN", "server.tags.forbidden");
      if (found.length !== requested.length) throw tagError("NOT_FOUND", "server.tags.mergeMissing");

      const from = [...new Set(input.fromTagIds)];
      const ph = from.map(() => "?").join(",");
      const affected = await bookmarksWithTags(ctx.env.DB, from);
      const now = Date.now();
      await ctx.env.DB.batch([
        // Move every link to the target tag. A bookmark that already has the target keeps
        // one link; a human link wins over an AI one (spec: human attachment takes priority).
        ctx.env.DB.prepare(
          `INSERT INTO bookmark_tags (bookmark_id, tag_id, attached_by, attached_at)
           SELECT bookmark_id, ?, CASE WHEN SUM(attached_by = 'human') > 0 THEN 'human' ELSE 'ai' END, ?
           FROM bookmark_tags WHERE tag_id IN (${ph}) GROUP BY bookmark_id
           ON CONFLICT(bookmark_id, tag_id) DO UPDATE SET
             attached_by = CASE WHEN excluded.attached_by = 'human' THEN 'human' ELSE bookmark_tags.attached_by END`,
        ).bind(input.intoTagId, now, ...from),
        // bookmark_tags rows of the merged tags go with them (ON DELETE CASCADE)
        ctx.env.DB.prepare(`DELETE FROM tags WHERE user_id = ? AND id IN (${ph})`).bind(ctx.user.id, ...from),
      ]);
      reindexLater(ctx, affected);
      return { mergedIntoTagId: input.intoTagId, deletedTags: from };
    }),
});
