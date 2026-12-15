// bookmarks.searchBookmarks (the official clients' search; spec §8.5.1): keyword search
// over D1 with a subset of Karakeep's query language. Semantic search stays dashboard-only
// (§12.4), so only searchMode "fts" is accepted, as upstream does with semantic search off.
//
// Query syntax (terms are AND-ed; a leading "-" or "!" negates a qualifier):
//   words / "quoted phrases"   match title, URL, description, note, AI summary or a tag name
//                              (Latin words match at a word start: "ai" doesn't hit "kitchenaid")
//   #tag  tag:name             has that tag (case-insensitive; quotes allowed: #"to read")
//   is:fav  is:archived  is:tagged
//   url:part                   URL contains
//   after:YYYY-MM-DD  before:YYYY-MM-DD   saved on/after, on/before (UTC day)
// Bare "and" is ignored (terms are AND-ed anyway). "or" and parentheses are not supported:
// "or" is ignored too, so "a or b" finds bookmarks matching both. Anything else is text.

export interface ParsedQuery {
  text: string[];
  tags: { name: string; neg: boolean }[];
  fav?: boolean;
  archived?: boolean;
  tagged?: boolean;
  urls: { part: string; neg: boolean }[];
  after?: number;
  before?: number;
}

export function parseQuery(input: string): ParsedQuery {
  const q: ParsedQuery = { text: [], tags: [], urls: [] };
  const tokenRe = /(-|!)?(?:(#|[a-z]+:)?(?:"([^"]*)"|(\S+)))/gi;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(input))) {
    const neg = !!m[1];
    const prefix = (m[2] ?? "").toLowerCase();
    const value = (m[3] ?? m[4] ?? "").trim();
    if (!value) continue;
    const lower = value.toLowerCase();
    if (prefix === "#" || prefix === "tag:") {
      q.tags.push({ name: value, neg });
    } else if (prefix === "is:" && ["fav", "favourited", "favorited", "archived", "tagged"].includes(lower)) {
      if (lower === "archived") q.archived = !neg;
      else if (lower === "tagged") q.tagged = !neg;
      else q.fav = !neg;
    } else if (prefix === "url:") {
      q.urls.push({ part: value, neg });
    } else if ((prefix === "after:" || prefix === "before:") && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const day = Date.parse(value + "T00:00:00Z");
      if (Number.isNaN(day)) q.text.push(m[0].replace(/^[-!]/, ""));
      else if (prefix === "after:") q.after = day;
      else q.before = day + 86_400_000 - 1;
    } else if (!prefix && !neg && /^(and|or)$/i.test(value) && !m[3]) {
      continue;
    } else {
      // plain text (a negated word is searched without its sign; quotes kept as one phrase)
      q.text.push(prefix ? prefix + value : value);
    }
  }
  return q;
}

const like = (s: string) => "%" + s.replace(/[\\%_]/g, (c) => "\\" + c) + "%";

function matchesTerm(hay: string | null, needle: string): boolean {
  if (!hay) return false;
  const h = hay.toLowerCase();
  if (!/^[a-z0-9]/i.test(needle)) return h.includes(needle);
  for (let i = h.indexOf(needle); i !== -1; i = h.indexOf(needle, i + 1)) {
    if (i === 0 || !/[a-z0-9]/.test(h[i - 1]!)) return true;
  }
  return false;
}

type Row = {
  id: string;
  title: string | null;
  canonical_url: string;
  note: string | null;
  summary: string | null;
  description: string | null;
  tag_names: string | null;
  created_at: number;
};

const MAX_CANDIDATES = 1000;

/** Matching bookmark ids, ordered by `sortOrder` ("relevance": best first, then newest). */
export async function searchBookmarkIds(
  db: D1Database,
  userId: string,
  q: ParsedQuery,
  sortOrder: "relevance" | "asc" | "desc",
): Promise<string[]> {
  const where = ["b.user_id = ?"];
  const params: unknown[] = [userId];
  const TEXT_FIELDS = `(b.title LIKE ? ESCAPE '\\' OR b.canonical_url LIKE ? ESCAPE '\\' OR b.note LIKE ? ESCAPE '\\'
    OR b.summary LIKE ? ESCAPE '\\' OR l.description LIKE ? ESCAPE '\\'
    OR EXISTS (SELECT 1 FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = b.id AND t.name LIKE ? ESCAPE '\\'))`;
  for (const term of q.text) {
    where.push(TEXT_FIELDS);
    params.push(...Array(6).fill(like(term)));
  }
  for (const tag of q.tags) {
    where.push(
      `${tag.neg ? "NOT " : ""}EXISTS (SELECT 1 FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = b.id AND lower(t.name) = lower(?))`,
    );
    params.push(tag.name);
  }
  if (q.fav !== undefined) {
    where.push("b.favourited = ?");
    params.push(q.fav ? 1 : 0);
  }
  if (q.archived !== undefined) {
    where.push("b.archived = ?");
    params.push(q.archived ? 1 : 0);
  }
  if (q.tagged !== undefined) {
    where.push(`${q.tagged ? "" : "NOT "}EXISTS (SELECT 1 FROM bookmark_tags bt WHERE bt.bookmark_id = b.id)`);
  }
  for (const u of q.urls) {
    where.push(`b.canonical_url ${u.neg ? "NOT " : ""}LIKE ? ESCAPE '\\'`);
    params.push(like(u.part));
  }
  if (q.after !== undefined) {
    where.push("b.created_at >= ?");
    params.push(q.after);
  }
  if (q.before !== undefined) {
    where.push("b.created_at <= ?");
    params.push(q.before);
  }

  const rows = await db
    .prepare(
      `SELECT b.id, b.title, b.canonical_url, b.note, b.summary, l.description, b.created_at,
              (SELECT group_concat(t.name, ' | ') FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = b.id) AS tag_names
       FROM bookmarks b LEFT JOIN bookmark_links l ON l.id = b.id
       WHERE ${where.join(" AND ")}
       ORDER BY b.created_at DESC, b.id DESC LIMIT ${MAX_CANDIDATES}`,
    )
    .bind(...params)
    .all<Row>();

  const needles = q.text.map((t) => t.toLowerCase());
  const scored: { row: Row; score: number }[] = [];
  for (const row of rows.results ?? []) {
    let score = 0;
    let all = true;
    for (const n of needles) {
      // weights: title 4, tag 3, description/summary 2, note/URL 1
      const s =
        (matchesTerm(row.title, n) ? 4 : 0) +
        (matchesTerm(row.tag_names, n) ? 3 : 0) +
        (matchesTerm(row.description, n) || matchesTerm(row.summary, n) ? 2 : 0) +
        (matchesTerm(row.note, n) || matchesTerm(row.canonical_url, n) ? 1 : 0);
      if (s === 0) {
        all = false; // LIKE matched only mid-word
        break;
      }
      score += s;
    }
    if (all) scored.push({ row, score });
  }
  if (sortOrder === "asc") scored.reverse();
  else if (sortOrder === "relevance") scored.sort((a, b) => b.score - a.score); // stable: newest first within a score
  return scored.map((s) => s.row.id);
}
