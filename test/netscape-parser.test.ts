// Browser bookmark export parser. Runs in the node project: the parser ships as source
// text and is evaluated here exactly as the dashboard embeds it (workerd forbids eval).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NETSCAPE_PARSER_JS } from "../src/import/netscape";

type Parsed = {
  items: { url: string; title: string; addedAt: number | null; folders: string[] }[];
  folderCount: number;
  skipped: { nonWeb: number; duplicates: number };
};
const parse = new Function(NETSCAPE_PARSER_JS + "\nreturn parseNetscapeBookmarks;")() as (html: string) => Parsed;
const fixture = readFileSync(new URL("./fixtures/chrome-bookmarks.html", import.meta.url), "utf8");

describe("parseNetscapeBookmarks", () => {
  const result = parse(fixture);

  it("keeps web links with titles, dates and folder tags", () => {
    expect(result.items).toEqual([
      { url: "https://example.com/bread?x=1&y=2", title: "Sourdough & Rye | Bakers' Guide", addedAt: 1492839114000, folders: ["Recipes & Food"] },
      { url: "https://example.com/cake", title: "Chocolate cake", addedAt: 1492839200000, folders: ["Recipes & Food", "Desserts"] },
      { url: "https://example.org/top", title: "Top-level link", addedAt: 1442808688000, folders: [] },
      { url: "http://localhost:3750/", title: "Gitea", addedAt: 1773703214000, folders: [] },
      { url: "https://example.net/no-date", title: "Untitled page", addedAt: null, folders: [] },
      { url: "https://example.net/ms", title: "Millisecond date", addedAt: 1747467058000, folders: [] },
    ]);
  });

  it("skips browser root folders, counts folders, non-web links and duplicates", () => {
    expect(result.folderCount).toBe(2);
    expect(result.skipped).toEqual({ nonWeb: 2, duplicates: 1 });
  });

  it("merges the folders of a duplicate into the first copy", () => {
    const html = `<DL><p><DT><H3>A</H3><DL><p><DT><A HREF="https://x.test/1">one</A></DL><p>
      <DT><H3>B</H3><DL><p><DT><A HREF="https://x.test/1">one again</A></DL><p></DL>`;
    expect(parse(html).items).toEqual([{ url: "https://x.test/1", title: "one", addedAt: null, folders: ["A", "B"] }]);
  });

  it("treats titles and names as text and copes with junk", () => {
    const html = `<DL><DT><H3>&lt;script&gt;</H3><DL><DT><A HREF="https://x.test/2"><b>bold</b> &#x1F600;</A></DL></DL>`;
    expect(parse(html).items).toEqual([{ url: "https://x.test/2", title: "bold 😀", addedAt: null, folders: ["<script>"] }]);
    expect(parse("not a bookmarks file").items).toEqual([]);
    expect(parse("").items).toEqual([]);
  });

  it("reads a Safari export: root Favorites / Bookmarks Menu give no tag, no dates, feed links skipped", () => {
    // Safari's root folders sit outside any <DL> and its links carry no ADD_DATE.
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<HTML><TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DT><H3>Favorites</H3>
<DL><p>
  <DT><A HREF="https://s.test/bar">On the bar</A>
  <DT><H3>Favourites</H3>
  <DL><p><DT><A HREF="https://s.test/own-fav">My own favourites folder</A></DL><p>
  <DT><H3>Work</H3>
  <DL><p>
    <DT><H3>Favourites</H3>
    <DL><p><DT><A HREF="https://s.test/nested">Nested fav</A></DL><p>
  </DL><p>
</DL><p>
<DT><H3>Bookmarks Menu</H3>
<DL><p><DT><A HREF="https://s.test/menu">In the menu</A></DL><p>
<DT><H3>News</H3>
<DL><p><DT><A HREF="feed://s.test/rss">A feed</A><DT><A HREF="https://s.test/news">News site</A></DL><p>
</HTML>`;
    const r = parse(html);
    expect(r.items).toEqual([
      { url: "https://s.test/bar", title: "On the bar", addedAt: null, folders: [] },
      { url: "https://s.test/own-fav", title: "My own favourites folder", addedAt: null, folders: ["Favourites"] },
      { url: "https://s.test/nested", title: "Nested fav", addedAt: null, folders: ["Work", "Favourites"] },
      { url: "https://s.test/menu", title: "In the menu", addedAt: null, folders: [] },
      { url: "https://s.test/news", title: "News site", addedAt: null, folders: ["News"] },
    ]);
    expect(r.skipped).toEqual({ nonWeb: 1, duplicates: 0 });
  });

  it("is safe to embed in the dashboard's template literal and script tag", () => {
    expect(NETSCAPE_PARSER_JS).not.toContain("${");
    expect(NETSCAPE_PARSER_JS).not.toContain("`");
    expect(NETSCAPE_PARSER_JS.toLowerCase()).not.toContain("</script");
  });
});
