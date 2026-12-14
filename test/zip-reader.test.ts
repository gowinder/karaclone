// Zip reader for Safari's export (node project: the reader ships as source text and is
// evaluated here exactly as the dashboard embeds it). Zips are built in the test from
// synthetic data with node:zlib.
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ZIP_READER_JS } from "../src/import/zip";

type Read = (buf: ArrayBuffer) => Promise<{ html: string; name: string }>;
const load = (DS: typeof DecompressionStream = DecompressionStream) =>
  new Function("DecompressionStream", ZIP_READER_JS + "\nreturn readBookmarksFromZip;")(DS) as Read;
const read = load();

type Entry = { name: string; data: string | Buffer; method?: 0 | 8; declaredSize?: number; flags?: number };

/** Minimal zip writer: local headers + central directory + EOCD (CRCs left 0: the reader ignores them). */
function makeZip(entries: Entry[]): ArrayBuffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, "utf8");
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const name = Buffer.from(e.name, "utf8");
    const size = e.declaredSize ?? raw.length;
    const flags = (e.flags ?? 0) | 0x800;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(size, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...locals, cd, eocd]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

const BOOKMARKS = `<!DOCTYPE NETSCAPE-Bookmark-file-1><H1>Bookmarks</H1><DT><H3>Favorites</H3><DL><p><DT><A HREF="https://z.test/é">Café</A></DL><p>`;

async function errorOf(p: Promise<unknown>) {
  try {
    await p;
    return "OK";
  } catch (e) {
    return (e as Error).message;
  }
}

describe("readBookmarksFromZip", () => {
  it("reads only the bookmarks HTML of a Safari export; other files are never decompressed", async () => {
    let streams = 0;
    class SpyDS extends DecompressionStream {
      constructor(format: CompressionFormat) {
        super(format);
        streams++;
      }
    }
    const zip = makeZip([
      { name: "Safari Export 2026-12-12/", data: "", method: 0 },
      { name: "Safari Export 2026-12-12/Passwords.csv", data: "url,user,password\nhttps://a.test,u,secret" },
      { name: "Safari Export 2026-12-12/History.json", data: "{}" },
      { name: "__MACOSX/Safari Export 2026-12-12/._Bookmarks.html", data: "junk" },
      { name: "Safari Export 2026-12-12/Bookmarks.html", data: BOOKMARKS },
    ]);
    const r = await load(SpyDS)(zip);
    expect(r).toEqual({ html: BOOKMARKS, name: "Safari Export 2026-12-12/Bookmarks.html" });
    expect(streams).toBe(1);
  });

  it("prefers Bookmarks.html, else takes another .html; reads stored entries", async () => {
    const zip = makeZip([
      { name: "export/other.html", data: "<p>other</p>", method: 0 },
      { name: "export/Bookmarks.html", data: BOOKMARKS, method: 0 },
    ]);
    expect((await read(zip)).name).toBe("export/Bookmarks.html");
    expect((await read(makeZip([{ name: "favs.htm", data: BOOKMARKS }]))).html).toBe(BOOKMARKS);
  });

  it("rejects zips without bookmarks, non-zips, oversized and unsupported entries", async () => {
    expect(await errorOf(read(makeZip([{ name: "History.json", data: "{}" }, { name: "__MACOSX/._a.html", data: "x" }])))).toBe("nohtml");
    const notZip = new TextEncoder().encode("<html>not a zip</html>".padEnd(64, " "));
    expect(await errorOf(read(notZip.buffer as ArrayBuffer))).toBe("nozip");
    expect(await errorOf(read(new ArrayBuffer(4)))).toBe("nozip");
    // declared over 20 MB
    expect(await errorOf(read(makeZip([{ name: "Bookmarks.html", data: BOOKMARKS, declaredSize: 21 * 1024 * 1024 }])))).toBe("toolarge");
    // header lies: declares little, inflates to over 20 MB
    const bomb = Buffer.alloc(21 * 1024 * 1024, 0x61);
    expect(await errorOf(read(makeZip([{ name: "Bookmarks.html", data: bomb, declaredSize: 100 }])))).toBe("toolarge");
    // encrypted
    expect(await errorOf(read(makeZip([{ name: "Bookmarks.html", data: BOOKMARKS, flags: 1 }])))).toBe("unsupported");
    // corrupt deflate data
    const bad = makeZip([{ name: "Bookmarks.html", data: Buffer.from([0xff, 0xff, 0xff, 0xff]), method: 0 }]);
    new DataView(bad).setUint16(8, 8, true); // claim deflate in the local header…
    const cdAt = new Uint8Array(bad).length - 22 - 46 - "Bookmarks.html".length;
    new DataView(bad).setUint16(cdAt + 10, 8, true); // …and in the central directory
    expect(await errorOf(read(bad))).toBe("nozip");
  });

  it("is safe to embed in the dashboard's template literal and script tag", () => {
    expect(ZIP_READER_JS).not.toContain("${");
    expect(ZIP_READER_JS).not.toContain("`");
    expect(ZIP_READER_JS.toLowerCase()).not.toContain("</script");
  });
});
