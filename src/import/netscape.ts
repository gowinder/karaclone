// Browser bookmark export parser (Netscape bookmark file format: Chrome, Edge, Firefox,
// Safari all export it). It runs in the dashboard, not in the Worker: a large export is
// megabytes of HTML, and parsing it in a request risks the free plan's 10 ms CPU limit.
//
// It is kept as source text so the no-build dashboard can embed it verbatim, and so its
// tests can evaluate exactly what ships (test/netscape-parser.test.ts, node project:
// workerd forbids `new Function`). Plain ES5, self-contained, no `${` or backticks.
//
// parseNetscapeBookmarks(html) → {
//   items: [{ url, title, addedAt (ms or null), folders: [names, outermost first] }],
//   folderCount, skipped: { nonWeb, duplicates }
// }
// - Browser root folders (bookmarks bar / toolbar / menu / other / mobile, Safari's
//   top-level Favorites) give no tag.
// - Only http(s) links are kept; duplicate URLs keep the first copy and merge folders.
// - ICON data URIs and other attributes are ignored.
export const MAX_BROWSER_IMPORT_ITEMS = 5000;

export const NETSCAPE_PARSER_JS = String.raw`
function parseNetscapeBookmarks(html) {
  var ROOT_NAMES = {
    "bookmarks bar": 1, "bookmarks toolbar": 1, "bookmarks menu": 1, "other bookmarks": 1,
    "mobile bookmarks": 1, "favorites bar": 1, "favourites bar": 1, "other favorites": 1,
    "other favourites": 1, "bookmarks": 1
  };
  var MAX_FOLDERS = 10, MAX_NAME = 100, MAX_TITLE = 500, MAX_URL = 2048;
  function decode(s) {
    return s.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp);/gi, function (all, e) {
      var k = e.toLowerCase();
      if (k === "amp") return "&";
      if (k === "lt") return "<";
      if (k === "gt") return ">";
      if (k === "quot") return '"';
      if (k === "apos") return "'";
      if (k === "nbsp") return " ";
      var code = k.charAt(1) === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      try { return String.fromCodePoint(code); } catch (err) { return all; }
    });
  }
  function text(s) {
    return decode(s.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
  }
  function attr(attrs, name) {
    var m = new RegExp("\\b" + name + "\\s*=\\s*\"([^\"]*)\"", "i").exec(attrs);
    return m ? decode(m[1]).trim() : null;
  }
  function toMillis(v) {
    if (!v || !/^[0-9]+$/.test(v)) return null;
    var n = parseInt(v, 10);
    if (!n) return null;
    if (n < 1e11) return n * 1000;     // seconds (Chrome, Firefox, Edge)
    if (n < 1e14) return n;            // milliseconds
    return Math.floor(n / 1000);       // microseconds
  }
  var token = /<DT>\s*<H3([^>]*)>([\s\S]*?)<\/H3>|<DT>\s*<A\s([^>]*)>([\s\S]*?)<\/A>|<DL\b[^>]*>|<\/DL>/gi;
  var stack = [];        // one entry per open <DL>: the folder name, or "" for none
  var pending = null;    // folder header waiting for its <DL>
  var items = [], byUrl = {}, folderNames = {}, nonWeb = 0, duplicates = 0;
  var m;
  while ((m = token.exec(html))) {
    if (m[2] !== undefined) {
      var name = text(m[2]).slice(0, MAX_NAME);
      var topLevel = stack.length <= 1;
      // Safari puts its root folders outside any <DL>; its bookmarks bar is "Favorites".
      // Only there, so a user's own "Favourites" folder one level down keeps its tag.
      var safariBar = stack.length === 0 && /^favou?rites$/i.test(name);
      var isRoot = /PERSONAL_TOOLBAR_FOLDER|UNFILED_BOOKMARKS_FOLDER/i.test(m[1]) || safariBar ||
        (topLevel && ROOT_NAMES.hasOwnProperty(name.toLowerCase()));
      pending = isRoot ? "" : name;
    } else if (m[4] !== undefined) {
      var url = attr(m[3], "HREF");
      if (!url || !/^https?:\/\//i.test(url) || url.length > MAX_URL) { nonWeb++; continue; }
      var folders = [];
      for (var i = 0; i < stack.length; i++) if (stack[i]) folders.push(stack[i]);
      folders = folders.slice(-MAX_FOLDERS);
      var existing = byUrl[url];
      if (existing) {
        duplicates++;
        for (var j = 0; j < folders.length; j++) {
          if (existing.folders.indexOf(folders[j]) === -1 && existing.folders.length < MAX_FOLDERS) existing.folders.push(folders[j]);
        }
        continue;
      }
      var item = { url: url, title: text(m[4]).slice(0, MAX_TITLE), addedAt: toMillis(attr(m[3], "ADD_DATE")), folders: folders };
      for (var k = 0; k < folders.length; k++) folderNames[folders[k]] = 1;
      byUrl[url] = item;
      items.push(item);
    } else if (m[0].charAt(1) === "/") {
      stack.pop();
    } else {
      stack.push(pending || "");
      pending = null;
    }
  }
  return { items: items, folderCount: Object.keys(folderNames).length, skipped: { nonWeb: nonWeb, duplicates: duplicates } };
}
`;
