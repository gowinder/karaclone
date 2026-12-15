// Reads the bookmarks HTML out of a zip, in the dashboard: Safari's "Export Browsing Data
// to File" gives a zip (Bookmarks.html, and possibly History.json, Passwords.csv, cards…).
// Only the bookmarks HTML entry is decompressed; no other file in the archive is read, and
// nothing but the parsed bookmarks leaves the browser.
//
// Kept as source text for the same reason as NETSCAPE_PARSER_JS: the no-build dashboard
// embeds it verbatim and test/zip-reader.test.ts (node project) evaluates exactly what
// ships. No `${`, backticks or a closing script tag. Uses DataView, Blob,
// DecompressionStream("deflate-raw") and TextDecoder (all current browsers, Node 18+).
//
// readBookmarksFromZip(arrayBuffer) → Promise<{ html, name }>
//   rejects with Error("nozip" | "nohtml" | "toolarge" | "unsupported")
export const ZIP_MAX_HTML_BYTES = 20 * 1024 * 1024;

export const ZIP_READER_JS = String.raw`
function readBookmarksFromZip(buffer) {
  var MAX_BYTES = 20 * 1024 * 1024, MAX_ENTRIES = 1000;
  function fail(code) { return Promise.reject(new Error(code)); }
  var bytes = new Uint8Array(buffer);
  var view = new DataView(buffer);
  var len = bytes.length;
  if (len < 22 || view.getUint32(0, true) !== 0x04034b50) return fail("nozip");
  // End of central directory: last 22 bytes plus up to 64 KB of comment.
  var eocd = -1;
  for (var p = len - 22; p >= 0 && p >= len - 22 - 65535; p--) {
    if (view.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
  }
  if (eocd < 0) return fail("nozip");
  var count = view.getUint16(eocd + 10, true);
  var cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) return fail("unsupported"); // ZIP64
  if (count > MAX_ENTRIES) return fail("unsupported");
  var utf8 = new TextDecoder("utf-8");
  var best = null, pos = cdOffset;
  for (var i = 0; i < count; i++) {
    if (pos + 46 > len || view.getUint32(pos, true) !== 0x02014b50) return fail("nozip");
    var nameLen = view.getUint16(pos + 28, true);
    var entry = {
      flags: view.getUint16(pos + 8, true),
      method: view.getUint16(pos + 10, true),
      compSize: view.getUint32(pos + 20, true),
      size: view.getUint32(pos + 24, true),
      local: view.getUint32(pos + 42, true),
      name: utf8.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    };
    pos += 46 + nameLen + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
    var base = entry.name.split("/").pop();
    if (!/\.html?$/i.test(base) || base.charAt(0) === "." || /(^|\/)__MACOSX\//.test(entry.name)) continue;
    var preferred = base.toLowerCase() === "bookmarks.html";
    if (!best || (preferred && !best.preferred)) { entry.preferred = preferred; best = entry; }
  }
  if (!best) return fail("nohtml");
  if (best.flags & 1) return fail("unsupported"); // encrypted
  if (best.size > MAX_BYTES) return fail("toolarge");
  var lp = best.local;
  if (lp + 30 > len || view.getUint32(lp, true) !== 0x04034b50) return fail("nozip");
  var start = lp + 30 + view.getUint16(lp + 26, true) + view.getUint16(lp + 28, true);
  if (start + best.compSize > len) return fail("nozip");
  var data = bytes.subarray(start, start + best.compSize);
  function done(out) { return { html: utf8.decode(out), name: best.name }; }
  if (best.method === 0) return Promise.resolve(done(data));
  if (best.method !== 8) return fail("unsupported");
  var reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  var chunks = [], total = 0;
  function pump() {
    return reader.read().then(function (r) {
      if (r.done) {
        var out = new Uint8Array(total), off = 0;
        for (var k = 0; k < chunks.length; k++) { out.set(chunks[k], off); off += chunks[k].length; }
        return done(out);
      }
      total += r.value.length;
      if (total > MAX_BYTES) {
        reader.cancel();
        throw new Error("toolarge");
      }
      chunks.push(r.value);
      return pump();
    });
  }
  return pump().catch(function (err) {
    var code = err && err.message;
    throw new Error(code === "toolarge" ? "toolarge" : "nozip");
  });
}
`;
