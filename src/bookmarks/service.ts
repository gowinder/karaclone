import { canonicalizeUrl } from "../url/canonicalize.js";
import { parseQueueMessage } from "../queue/contracts.js";
import { fetchPageMeta, type PageMeta } from "./page-meta.js";
import { intranetTagStatements, isIntranetUrl } from "../url/intranet.js";

export interface CreateBookmarkInput {
  userId: string;
  url: string;
  title?: string | null;
  source?: string | null;
  fetchImpl?: typeof fetch;
}

export interface ServiceBookmark {
  id: string;
  userId: string;
  canonicalUrl: string;
  title: string | null;
  note: string | null;
  summary: string | null;
  description: string | null;
  favicon: string | null;
  imageUrl: string | null;
  archived: boolean;
  favourited: boolean;
  source: "api" | "web" | "cli" | "mobile" | "extension" | "singlefile" | "rss" | "import" | null;
  crawlStatus: "pending" | "success" | "failure" | null;
  taggingStatus: "pending" | "success" | "failure" | null;
  tags: { id: string; name: string; attachedBy: "ai" | "human" }[];
  createdAt: Date;
  modifiedAt: Date | null;
}

export interface CreateBookmarkResult {
  bookmark: ServiceBookmark;
  created: boolean;
}

export interface Cursor {
  createdAt: Date;
  id: string;
}

export interface ListOptions {
  limit: number;
  cursor: Cursor | null;
  /** true/false filters; undefined → both (upstream: no archived filter) */
  archived?: boolean;
  /** true/false filters; undefined → both */
  favourited?: boolean;
  /** Only bookmarks carrying this tag (any attachment type). */
  tagId?: string;
  sortOrder: "asc" | "desc";
}

export interface ListResult {
  bookmarks: ServiceBookmark[];
  nextCursor: Cursor | null;
}

interface BookmarkDbRow {
  id: string;
  user_id: string;
  canonical_url: string;
  title: string | null;
  note: string | null;
  summary: string | null;
  archived: number;
  favourited: number;
  source: string | null;
  crawl_status: string | null;
  tagging_status: string | null;
  created_at: number;
  modified_at: number | null;
  description?: string | null;
  favicon?: string | null;
  image_url?: string | null;
}

function mapRow(row: BookmarkDbRow): ServiceBookmark {
  return {
    id: row.id,
    userId: row.user_id,
    canonicalUrl: row.canonical_url,
    title: row.title,
    note: row.note,
    summary: row.summary,
    archived: row.archived === 1,
    favourited: row.favourited === 1,
    source: row.source as "api" | "web" | "cli" | "mobile" | "extension" | "singlefile" | "rss" | "import" | null,
    crawlStatus: row.crawl_status as "pending" | "success" | "failure" | null,
    taggingStatus: row.tagging_status as "pending" | "success" | "failure" | null,
    tags: [],
    createdAt: new Date(row.created_at),
    modifiedAt: row.modified_at === null ? null : new Date(row.modified_at),
    description: row.description ?? null,
    favicon: row.favicon ?? null,
    imageUrl: row.image_url ?? null,
  };
}

export async function createBookmark(
  db: D1Database,
  queue: { send: (payload: unknown) => Promise<unknown> },
  input: CreateBookmarkInput,
): Promise<CreateBookmarkResult> {
  const canonical = canonicalizeUrl(input.url);
  const existing = await db
    .prepare("SELECT b.*, l.description, l.favicon, l.image_url FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id WHERE b.user_id = ? AND b.canonical_url = ?")
    .bind(input.userId, canonical)
    .first<BookmarkDbRow>();
  if (existing) {
    return { bookmark: mapRow(existing), created: false };
  }

  const id = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const now = Date.now();
  const title = input.title ?? null;
  const source = input.source ?? null;

  // 抓取网页简介（失败不阻塞创建）。内网链接 Worker 无法访问：不抓取，打 "intranet" 标签。
  const intranet = isIntranetUrl(canonical);
  const meta: PageMeta = intranet
    ? { title: null, description: null, favicon: null, image: null }
    : await fetchPageMeta(canonical, { fetchImpl: input.fetchImpl });
  const metaTitle = title ?? meta.title;
  // The response keeps crawlStatus "pending" (spec §9.1 locked response); the enrichment job
  // settles it from crawled_at, which is only set when the page could be read.
  const crawledAt = meta.title || meta.description || meta.favicon || meta.image ? now : null;

  await db.batch([
    db
      .prepare(
        "INSERT INTO bookmarks (id, user_id, canonical_url, title, source, crawl_status, tagging_status, created_at, modified_at) VALUES (?, ?, ?, ?, ?, 'pending', 'pending', ?, ?)",
      )
      .bind(id, input.userId, canonical, metaTitle, source, now, now),
    db
      .prepare("INSERT INTO bookmark_links (id, url, title, description, favicon, image_url, crawled_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, canonical, metaTitle, meta.description, meta.favicon, meta.image, crawledAt),
    db
      .prepare(
        "INSERT INTO enrichment_jobs (id, bookmark_id, user_id, url_snapshot, status, attempt, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)",
      )
      .bind(jobId, id, input.userId, canonical, now, now),
    ...(intranet ? intranetTagStatements(db, input.userId, id, now) : []),
  ]);

  const payload = parseQueueMessage({
    bookmarkId: id,
    jobId,
    urlSnapshot: canonical,
    requestedAt: new Date().toISOString(),
  });
  try {
    await queue.send(payload);
  } catch (err) {
    // Queue send 失败不回滚已提交书签；job 保持 pending，写结构化 error log
    console.error(JSON.stringify({ event: "queue_send_failed", bookmarkId: id, jobId, error: String(err) }));
  }

  const row = await db.prepare("SELECT b.*, l.description, l.favicon, l.image_url FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id WHERE b.id = ?").bind(id).first<BookmarkDbRow>();
  if (!row) throw new Error("BOOKMARK_INSERT_FAILED");
  return { bookmark: mapRow(row), created: true };
}

export async function getBookmarks(
  db: D1Database,
  userId: string,
  opts: ListOptions,
): Promise<ListResult> {
  const { limit, cursor, archived, sortOrder } = opts;
  const asc = sortOrder === "asc";
  const cmp = asc ? ">" : "<";
  const order = asc ? "ASC" : "DESC";

  const select = `SELECT b.*, l.description, l.favicon, l.image_url
    FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id`;
  const where = ["b.user_id = ?"];
  const params: unknown[] = [userId];
  if (archived !== undefined) {
    where.push("b.archived = ?");
    params.push(archived ? 1 : 0);
  }
  if (opts.favourited !== undefined) {
    where.push("b.favourited = ?");
    params.push(opts.favourited ? 1 : 0);
  }
  if (opts.tagId) {
    where.push("EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.bookmark_id = b.id AND bt.tag_id = ?)");
    params.push(opts.tagId);
  }
  if (cursor) {
    const cursorMs = cursor.createdAt.getTime();
    where.push(`((b.created_at ${cmp} ?) OR (b.created_at = ? AND b.id ${cmp} ?))`);
    params.push(cursorMs, cursorMs, cursor.id);
  }
  const rows = await db
    .prepare(`${select} WHERE ${where.join(" AND ")} ORDER BY b.created_at ${order}, b.id ${order} LIMIT ?`)
    .bind(...params, limit + 1)
    .all<BookmarkDbRow>()
    .then((r) => (r.results ?? []) as BookmarkDbRow[]);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page.at(-1);

  const bookmarks = page.map(mapRow);
  await attachTags(db, bookmarks);

  return {
    bookmarks,
    nextCursor: hasMore && last ? { createdAt: new Date(last.created_at), id: last.id } : null,
  };
}

export async function updateReadingProgress(
  db: D1Database,
  input: {
    userId: string;
    bookmarkId: string;
    readingProgressOffset: number;
    readingProgressAnchor: string | null;
    readingProgressPercent: number;
  },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO reading_progress (bookmark_id, user_id, offset, anchor, percent, modified_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(bookmark_id, user_id) DO UPDATE SET offset = excluded.offset, anchor = excluded.anchor, percent = excluded.percent, modified_at = excluded.modified_at",
    )
    .bind(
      input.bookmarkId,
      input.userId,
      input.readingProgressOffset,
      input.readingProgressAnchor,
      input.readingProgressPercent,
      Date.now(),
    )
    .run();
}

export async function getReadingProgress(
  db: D1Database,
  userId: string,
  bookmarkId: string,
): Promise<{
  readingProgressOffset: number;
  readingProgressAnchor: string | null;
  readingProgressPercent: number;
} | null> {
  const row = await db
    .prepare("SELECT offset, anchor, percent FROM reading_progress WHERE bookmark_id = ? AND user_id = ?")
    .bind(bookmarkId, userId)
    .first<{ offset: number; anchor: string | null; percent: number }>();
  if (!row) return null;
  return {
    readingProgressOffset: row.offset,
    readingProgressAnchor: row.anchor,
    readingProgressPercent: row.percent,
  };
}

// 批量查书签的标签（bookmark_tags join tags），就地写入 bookmark.tags
async function attachTags(db: D1Database, bookmarks: ServiceBookmark[]): Promise<void> {
  if (bookmarks.length === 0) return;
  const placeholders = bookmarks.map(() => "?").join(",");
  const tagRows = await db
    .prepare(
      `SELECT bt.bookmark_id, t.id, t.name, bt.attached_by
       FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id
       WHERE bt.bookmark_id IN (${placeholders})
       ORDER BY bt.attached_at ASC, t.name ASC`,
    )
    .bind(...bookmarks.map((b) => b.id))
    .all<{ bookmark_id: string; id: string; name: string; attached_by: string }>();
  const byBookmark = new Map<string, ServiceBookmark["tags"]>();
  for (const r of tagRows.results ?? []) {
    const list = byBookmark.get(r.bookmark_id) ?? [];
    list.push({ id: r.id, name: r.name, attachedBy: r.attached_by as "ai" | "human" });
    byBookmark.set(r.bookmark_id, list);
  }
  for (const b of bookmarks) {
    b.tags = byBookmark.get(b.id) ?? [];
  }
}

/**
 * Load specific bookmarks of one user, in the order of `ids`. Ids that don't exist
 * or belong to another user are dropped (e.g. stale entries from a search index).
 */
export async function getBookmarksByIds(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<ServiceBookmark[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = await db
    .prepare(
      `SELECT b.*, l.description, l.favicon, l.image_url
       FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id
       WHERE b.user_id = ? AND b.id IN (${placeholders})`,
    )
    .bind(userId, ...ids)
    .all<BookmarkDbRow>();
  const byId = new Map((rows.results ?? []).map((r) => [r.id, mapRow(r)]));
  const bookmarks = ids.flatMap((id) => {
    const bm = byId.get(id);
    return bm ? [bm] : [];
  });
  await attachTags(db, bookmarks);
  return bookmarks;
}
