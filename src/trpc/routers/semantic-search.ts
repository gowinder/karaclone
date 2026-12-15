// KaraClone-only router for the dashboard's semantic search (not part of the Karakeep
// client protocol; the official clients keep search.semanticSearchEnabled = false).
import { z } from "zod";
import { protectedProcedure, router } from "../base.js";
import { zBookmarkSchema } from "../../contracts/bookmarks.js";
import { getBookmarksByIds } from "../../bookmarks/service.js";
import { EMBEDDING_MODEL, filterRelevant, isSemanticSearchAvailable, keywordQuery, semanticQuery } from "../../search/semantic.js";
import { LocalizedError } from "../../i18n/server.js";
import { toContractBookmark } from "./bookmarks.js";

export const semanticSearchRouter = router({
  status: protectedProcedure
    .output(
      z.object({
        available: z.boolean(),
        model: z.string().nullable(),
        /** Bookmarks with a vector from the current model (some may be out of date). */
        indexed: z.number(),
        total: z.number(),
      }),
    )
    .query(async ({ ctx }) => {
      const total = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM bookmarks WHERE user_id = ?")
        .bind(ctx.user.id)
        .first<{ n: number }>();
      if (!isSemanticSearchAvailable(ctx.env)) {
        return { available: false, model: null, indexed: 0, total: total?.n ?? 0 };
      }
      const indexed = await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM bookmark_embeddings WHERE user_id = ? AND model = ?")
        .bind(ctx.user.id, EMBEDDING_MODEL)
        .first<{ n: number }>();
      return { available: true, model: EMBEDDING_MODEL, indexed: indexed?.n ?? 0, total: total?.n ?? 0 };
    }),

  query: protectedProcedure
    .input(
      z.object({
        text: z.string().trim().min(1).max(500),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    // score: similarity of the vector match; null for a keyword-only match.
    .output(z.object({ results: z.array(z.object({ bookmark: zBookmarkSchema, score: z.number().nullable() })) }))
    .query(async ({ input, ctx }) => {
      if (!isSemanticSearchAvailable(ctx.env)) throw new LocalizedError("server.search.unavailable");
      const [matches, keywordIds] = await Promise.all([
        semanticQuery(ctx.env, ctx.user.id, input.text, input.limit),
        keywordQuery(ctx.env.DB, ctx.user.id, input.text, input.limit),
      ]);
      // Relevant vector matches first (best first), then keyword-only matches.
      const relevant = filterRelevant(matches);
      const scoreById = new Map(matches.map((m) => [m.id, m.score]));
      const keywordOnly = keywordIds.filter((id) => !relevant.some((m) => m.id === id));
      keywordOnly.sort((a, b) => (scoreById.get(b) ?? -1) - (scoreById.get(a) ?? -1));
      const ids = [...relevant.map((m) => m.id), ...keywordOnly].slice(0, input.limit);
      // D1 decides what exists: index entries for deleted bookmarks are dropped here.
      const bookmarks = await getBookmarksByIds(ctx.env.DB, ctx.user.id, ids);
      return {
        results: bookmarks.map((bm) => ({ bookmark: toContractBookmark(bm), score: scoreById.get(bm.id) ?? null })),
      };
    }),
});
