import { env } from "cloudflare:workers";
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { DEFAULT_LOCALE, LOCALES } from "../src/i18n/index";
import { LocalizedError, pickLocale, readStoredMessage, storeMessage, translate } from "../src/i18n/server";
import { renderReaderHtml } from "../src/bookmarks/reader-html";

async function caller(bearer?: string, acceptLanguage?: string) {
  const headers: Record<string, string> = {};
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (acceptLanguage) headers["Accept-Language"] = acceptLanguage;
  const req = new Request("https://example.com/trpc/x", { headers });
  const ctx = await createContext({ env: env as unknown as Env, req, executionCtx: {} as ExecutionContext });
  return appRouter.createCaller(ctx);
}

async function signupAndKey(email: string) {
  const c = await caller();
  await c.users.create({ name: "I18n User", email, password: "password123", confirmPassword: "password123" });
  return (await c.apiKeys.exchange({ keyName: "K", email, password: "password123" })).key;
}

describe("pickLocale", () => {
  it.each([
    [null, "en"],
    ["", "en"],
    ["zh-CN", "zh-CN"],
    ["zh-TW,zh;q=0.9", "zh-CN"],
    ["fr-FR,fr;q=0.9", "en"],
    ["fr-FR,zh-CN;q=0.8,en;q=0.5", "zh-CN"],
    ["en;q=0.4, zh-CN;q=0.9", "zh-CN"],
    ["zh-CN;q=0, en", "en"],
    ["*", "en"],
  ])("%j → %s", (header, expected) => {
    expect(pickLocale(header)).toBe(expected);
  });
});

describe("translate / stored messages", () => {
  it("fills placeholders and falls back to the default locale, then the key", () => {
    expect(translate("zh-CN", "server.llm.testOkModels", { count: 7 })).toBe("连接成功，7 个模型");
    expect(translate("en", "server.llm.testOkModels", { count: 7 })).toBe("Connected, 7 models");
    expect(translate("xx", "server.llm.testOk")).toBe(LOCALES[DEFAULT_LOCALE]!["server.llm.testOk"]);
    expect(translate("en", "no.such.key")).toBe("no.such.key");
  });

  it("LocalizedError.message is the default-locale text", () => {
    const err = new LocalizedError("server.import.sourceHttpError", { status: 502, body: "Bad gateway" });
    expect(err.message).toBe("Source server returned an error (HTTP 502): Bad gateway");
  });

  it("stores LocalizedError as a key and translates on read, in the reader's language", () => {
    const stored = storeMessage(new LocalizedError("server.import.sourceUnreachable"), "server.import.failed");
    expect(readStoredMessage(stored, "en")).toBe("Cannot connect to the source server");
    expect(readStoredMessage(stored, "zh-CN")).toBe("无法连接源服务器");
  });

  it("keeps raw upstream messages (optionally truncated) and uses the fallback key otherwise", () => {
    expect(storeMessage(new Error("LLM request failed: 429 slow down"), "server.llm.requestFailed")).toBe(
      "LLM request failed: 429 slow down",
    );
    expect(storeMessage(new Error("x".repeat(300)), "server.llm.requestFailed", 200)).toHaveLength(200);
    expect(readStoredMessage(storeMessage("not an error", "server.import.failed"), "zh-CN")).toBe("导入失败");
    expect(readStoredMessage("plain legacy text", "zh-CN")).toBe("plain legacy text");
    expect(readStoredMessage(null, "en")).toBeNull();
  });
});

describe("server messages follow Accept-Language", () => {
  it("testProvider message", async () => {
    const key = await signupAndKey("i18n-test-provider@test.com");
    expect((await (await caller(key)).llm.testProvider({ provider: "groq" })).message).toBe(
      "API key not configured for this provider",
    );
    expect((await (await caller(key, "zh-CN,zh;q=0.9")).llm.testProvider({ provider: "groq" })).message).toBe(
      "尚未配置 API Key",
    );
  });

  it("thrown LocalizedError is translated by the errorFormatter over HTTP", async () => {
    const key = await signupAndKey("i18n-http-error@test.com");
    const url = "https://example.com/api/trpc/llm.listModels?batch=1&input=" +
      encodeURIComponent(JSON.stringify({ 0: { json: { provider: "ollama" } } }));
    const messageIn = async (lang: string) => {
      const res = await SELF.fetch(url, { headers: { Authorization: `Bearer ${key}`, "Accept-Language": lang } });
      const [item] = (await res.json()) as [{ error: { json: { message: string } } }];
      return item.error.json.message;
    };
    expect(await messageIn("en-US")).toBe("Base URL not configured for this provider");
    expect(await messageIn("zh-CN")).toBe("尚未配置 Base URL");
  });

  it("stored job errors are translated when listed", async () => {
    const key = await signupAndKey("i18n-job-error@test.com");
    const me = await (await caller(key)).users.whoami();
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO import_jobs (id, user_id, source_url, email, api_key_enc, kind, status, total, imported, skipped, failed, error, created_at, updated_at) VALUES (?, ?, ?, ?, 'unused', 'import', 'failed', 0, 0, 0, 0, ?, ?, ?)",
    )
      .bind("job_i18n_err", me.id, "https://src.example.com", "a@b.c", storeMessage(new LocalizedError("server.import.sourceLoginFailed"), "server.import.failed"), now, now)
      .run();
    const en = await (await caller(key)).imports.listImportJobs();
    const zh = await (await caller(key, "zh-CN")).imports.listImportJobs();
    expect(en.find((j) => j.id === "job_i18n_err")?.error).toBe("Failed to sign in to the source server");
    expect(zh.find((j) => j.id === "job_i18n_err")?.error).toBe("源服务器登录失败");
  });

  it("reader HTML link text", () => {
    const bm = { title: "T", url: "https://example.com/", summary: null };
    expect(renderReaderHtml(bm)).toContain(">Open original link</a>");
    expect(renderReaderHtml(bm, "zh-CN")).toContain(">打开原链接</a>");
  });
});

describe("server locale keys", () => {
  // Every "server.*" key referenced from src/ must exist in the default locale.
  const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("all referenced keys exist", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    const used = new Set<string>();
    for (const text of Object.values(sources)) {
      for (const m of text.matchAll(/"(server\.[a-zA-Z0-9_.]+)"/g)) used.add(m[1]!);
    }
    expect(used.size).toBeGreaterThan(10);
    const missing = [...used].filter((k) => !(k in LOCALES[DEFAULT_LOCALE]!));
    expect(missing).toEqual([]);
  });
});
