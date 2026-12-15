// Intranet links (localhost, private IPs, LAN names): never fetched, tagged "intranet".
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { sha256Hex } from "../src/auth/api-key";
import { isIntranetUrl } from "../src/url/intranet";
import { createBookmark } from "../src/bookmarks/service";
import { handleImportBatch } from "../src/queue/import-consumer";

describe("isIntranetUrl", () => {
  it.each([
    "http://localhost:3750/",
    "http://app.localhost/",
    "http://127.0.0.1:8080/x",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.20:8123/lovelace",
    "http://169.254.1.1/",
    "http://100.101.102.103/", // Tailscale / CGNAT
    "http://[::1]:3000/",
    "http://[fd12:3456::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:192.168.0.1]/",
    "http://nas:5000/",
    "http://gitea/",
    "https://printer.local/",
    "http://router.lan/",
    "https://wiki.corp.internal/",
    "http://pi.home.arpa/",
  ])("%s is intranet", (url) => expect(isIntranetUrl(url)).toBe(true));

  it.each([
    "https://example.com/",
    "https://172.32.0.1/",
    "https://192.169.1.1/",
    "https://8.8.8.8/",
    "https://100.128.0.1/",
    "https://[2606:4700::1111]/",
    "https://localhost.example.com/",
    "https://lan.example.org/",
    "not a url",
  ])("%s is not intranet", (url) => expect(isIntranetUrl(url)).toBe(false));
});

let seq = 0;
async function seedUser(prefix: string) {
  const n = ++seq;
  const userId = `in_${prefix}_${n}`;
  const keyId = (`5${n}`.padStart(4, "0") + "99aa88bb77cc66dd55ee").slice(0, 20);
  const secret = `${keyId}666666666666`;
  await env.DB.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)").bind(userId, "I", `${userId}@test.com`, Date.now()).run();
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

function recordingFetch() {
  const fetched: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    fetched.push(String(url));
    return new Response(`<html><head><title>Fetched</title><meta property="og:image" content="https://cdn.example/i.png"></head></html>`, {
      headers: { "content-type": "text/html" },
    });
  }) as typeof fetch;
  return { fetched, fetchImpl };
}

async function tagsOf(bookmarkId: string) {
  const r = await env.DB.prepare("SELECT t.name, bt.attached_by FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = ?").bind(bookmarkId).all<{ name: string; attached_by: string }>();
  return r.results.map((x) => `${x.name}:${x.attached_by}`);
}

describe("intranet bookmarks", () => {
  it("saving one doesn't fetch it and tags it intranet (human)", async () => {
    const { userId } = await seedUser("create");
    const { fetched, fetchImpl } = recordingFetch();
    const queue = { send: async () => {} };
    const lan = await createBookmark(env.DB, queue, { userId, url: "http://192.168.1.20:8123/lovelace", title: "Home Assistant", fetchImpl });
    const web = await createBookmark(env.DB, queue, { userId, url: "https://example.com/web", fetchImpl });
    expect(fetched).toEqual(["https://example.com/web"]);
    expect(await tagsOf(lan.bookmark.id)).toEqual(["intranet:human"]);
    expect(await tagsOf(web.bookmark.id)).toEqual([]);
    expect(lan.bookmark).toMatchObject({ title: "Home Assistant", crawlStatus: "pending", imageUrl: null });
    expect(web.bookmark).toMatchObject({ title: "Fetched", crawlStatus: "pending", imageUrl: "https://cdn.example/i.png" });
    const crawled = await env.DB.prepare("SELECT id, crawled_at FROM bookmark_links WHERE id IN (?, ?)").bind(lan.bookmark.id, web.bookmark.id).all<{ id: string; crawled_at: number | null }>();
    const at = Object.fromEntries(crawled.results.map((r) => [r.id, r.crawled_at]));
    expect(at[lan.bookmark.id]).toBeNull(); // → the enrichment job settles it as "failure"
    expect(at[web.bookmark.id]).toEqual(expect.any(Number)); // → "success"
  });

  it("Refresh page previews tags existing intranet bookmarks instead of fetching them", async () => {
    const { userId, c, e, sent } = await seedUser("previews");
    for (const [id, url] of [["a", "http://localhost:3750/"], ["b", "https://example.com/b"], ["c", "http://nas:5000/"]] as const) {
      await env.DB.prepare("INSERT INTO bookmarks (id, user_id, canonical_url, title, created_at) VALUES (?, ?, ?, ?, ?)").bind(`${userId}_${id}`, userId, url, id, Date.now()).run();
      await env.DB.prepare("INSERT INTO bookmark_links (id, url) VALUES (?, ?)").bind(`${userId}_${id}`, url).run();
    }
    const { fetched, fetchImpl } = recordingFetch();
    const job = await c.imports.startMaintenanceJob({ kind: "previews" });
    const body = sent.shift()!;
    const batch = { queue: "karaclone-test-import", messages: [{ id: "m", attempts: 1, body, ack: () => {}, retry: () => {} }] } as unknown as MessageBatch<unknown>;
    await handleImportBatch(env.DB, batch, e, { fetchImpl });
    expect(fetched).toEqual(["https://example.com/b"]);
    expect(await tagsOf(`${userId}_a`)).toEqual(["intranet:human"]);
    expect(await tagsOf(`${userId}_c`)).toEqual(["intranet:human"]);
    expect(await tagsOf(`${userId}_b`)).toEqual([]);
    expect(await env.DB.prepare("SELECT status, processed, imported, failed FROM import_jobs WHERE id = ?").bind(job.id).first()).toEqual({
      status: "success",
      processed: 3,
      imported: 1,
      failed: 0,
    });
    expect((await c.tags.list({ nameContains: "intranet" })).tags).toHaveLength(1); // one shared tag
  });
});
