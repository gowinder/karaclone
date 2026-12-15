import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { encryptSecret, decryptSecret } from "../src/auth/secret-box";
import { runOpenAiCompatible } from "../src/ai/openai-compatible";

async function caller(bearer?: string) {
  const req = new Request("https://example.com/trpc/x", {
    headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
  });
  const ctx = await createContext({ env: env as unknown as Env, req, executionCtx: {} as ExecutionContext });
  return appRouter.createCaller(ctx);
}

async function signupAndKey(email: string) {
  const c = await caller();
  await c.users.create({ name: "LLM User", email, password: "password123", confirmPassword: "password123" });
  const { key } = await c.apiKeys.exchange({ keyName: "K", email, password: "password123" });
  return key;
}

describe("secret-box AES-GCM 加密", () => {
  it("加密解密往返", async () => {
    const enc = await encryptSecret("sk-ollama-secret-key", "test-key");
    expect(enc).toMatch(/^v1:/);
    expect(enc).not.toContain("sk-ollama-secret-key");
    expect(await decryptSecret(enc, "test-key")).toBe("sk-ollama-secret-key");
  });

  it("错误 key 解密失败", async () => {
    const enc = await encryptSecret("secret", "key-a");
    await expect(decryptSecret(enc, "key-b")).rejects.toThrow();
  });
});

describe("llm.getConfigs / setProviderConfig / setSelection", () => {
  it("默认无 provider 配置，selection 回退 workers-ai", async () => {
    const key = await signupAndKey("llm-default@test.com");
    const c = await caller(key);
    const cfg = await c.llm.getConfigs();
    expect(cfg.providers).toEqual([]);
    expect(cfg.selection).toMatchObject({
      chatProvider: "workers-ai",
      chatModel: "@cf/meta/llama-3.1-8b-instruct-fast",
      embeddingProvider: null,
      embeddingModel: null,
    });
  });

  it("配置两个 provider 各自独立（key 不泄露）", async () => {
    const key = await signupAndKey("llm-multi@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-or-v1-test-secret",
    });
    await c.llm.setProviderConfig({
      provider: "ollama-cloud",
      baseUrl: "https://ollama.com",
      apiKey: "ollama-key-123",
    });
    const cfg = await c.llm.getConfigs();
    expect(cfg.providers).toHaveLength(2);
    const or = cfg.providers.find((p) => p.provider === "openrouter");
    const oc = cfg.providers.find((p) => p.provider === "ollama-cloud");
    expect(or).toMatchObject({ baseUrl: "https://openrouter.ai/api/v1", apiKeyConfigured: true });
    expect(oc).toMatchObject({ baseUrl: "https://ollama.com", apiKeyConfigured: true });
    expect(JSON.stringify(cfg)).not.toContain("sk-or-v1-test-secret");
    expect(JSON.stringify(cfg)).not.toContain("ollama-key-123");
  });

  it("setSelection 保存 chat + embedding 双模型", async () => {
    const key = await signupAndKey("llm-sel@test.com");
    const c = await caller(key);
    await c.llm.setSelection({
      chatProvider: "openrouter",
      chatModel: "anthropic/claude-3.5-sonnet",
      embeddingProvider: "openrouter",
      embeddingModel: "text-embedding-3-small",
    });
    const cfg = await c.llm.getConfigs();
    expect(cfg.selection).toMatchObject({
      chatProvider: "openrouter",
      chatModel: "anthropic/claude-3.5-sonnet",
      embeddingProvider: "openrouter",
      embeddingModel: "text-embedding-3-small",
    });
  });

  it("setSelection 可只配 chat 不配 embedding", async () => {
    const key = await signupAndKey("llm-sel2@test.com");
    const c = await caller(key);
    await c.llm.setSelection({ chatProvider: "ollama-cloud", chatModel: "gpt-oss:120b" });
    const cfg = await c.llm.getConfigs();
    expect(cfg.selection).toMatchObject({
      chatProvider: "ollama-cloud",
      chatModel: "gpt-oss:120b",
      embeddingProvider: null,
      embeddingModel: null,
    });
  });

  it("未认证 → UNAUTHORIZED", async () => {
    const c = await caller();
    await expect(c.llm.getConfigs()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("api_key 落库为密文", async () => {
    const key = await signupAndKey("llm-enc@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "ollama-cloud", baseUrl: "https://ollama.com/v1", apiKey: "plain-secret-xyz" });
    const row = await env.DB.prepare("SELECT api_key_enc FROM user_llm_config WHERE user_id = (SELECT id FROM users WHERE email = 'llm-enc@test.com') AND provider = 'ollama-cloud'")
      .first<{ api_key_enc: string }>();
    expect(row?.api_key_enc).toMatch(/^v1:/);
    expect(row?.api_key_enc).not.toContain("plain-secret-xyz");
  });

  it("listModels workers-ai 硬编码单模型", async () => {
    const key = await signupAndKey("llm-list@test.com");
    const c = await caller(key);
    const { models } = await c.llm.listModels({ provider: "workers-ai" });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ id: "@cf/meta/llama-3.1-8b-instruct-fast", kind: "chat" });
  });

  it("listModels 未配置 key → 抛错", async () => {
    const key = await signupAndKey("llm-list2@test.com");
    const c = await caller(key);
    await expect(c.llm.listModels({ provider: "openrouter" })).rejects.toThrow("API key not configured");
  });

  it("testProvider 未配置 key → ok:false", async () => {
    const key = await signupAndKey("llm-test1@test.com");
    const c = await caller(key);
    const r = await c.llm.testProvider({ provider: "openrouter" });
    expect(r.ok).toBe(false);
    expect(r.message).toBe("API key not configured for this provider");
  });

  it("testProvider openrouter 成功 → ok:true", async () => {
    const key = await signupAndKey("llm-test2@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-v1-real" });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer sk-or-v1-real");
      return new Response(JSON.stringify({ choices: [{ message: { content: "pong" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    try {
      const r = await c.llm.testProvider({ provider: "openrouter" });
      expect(r.ok).toBe(true);
      expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("testProvider ollama-cloud 走 /v1/chat/completions", async () => {
    const key = await signupAndKey("llm-test3@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "ollama-cloud", baseUrl: "https://ollama.com", apiKey: "ollama-key" });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://ollama.com/v1/chat/completions");
      return new Response(JSON.stringify({ choices: [{ message: { content: "pong" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    try {
      const r = await c.llm.testProvider({ provider: "ollama-cloud" });
      expect(r.ok).toBe(true);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });

  it("testProvider 401 → ok:false + 错误信息", async () => {
    const key = await signupAndKey("llm-test4@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-bad" });
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async () => new Response("Unauthorized", { status: 401 }));
    try {
      const r = await c.llm.testProvider({ provider: "openrouter" });
      expect(r.ok).toBe(false);
      expect(r.message).toContain("401");
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });
});

describe("openai-compatible 调用", () => {
  it("OpenAI 格式响应解析", async () => {
    const result = await runOpenAiCompatible({
      baseUrl: "https://example.com/v1",
      apiKey: "k",
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl: async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "hello from openai" } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    expect(result).toBe("hello from openai");
  });

  it("Ollama 兼容响应解析（choices 数组）", async () => {
    const result = await runOpenAiCompatible({
      baseUrl: "https://ollama.com/v1",
      apiKey: "k",
      model: "gpt-oss:120b",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl: async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "hi from ollama" } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    expect(result).toBe("hi from ollama");
  });

  it("非 2xx → 抛错", async () => {
    await expect(
      runOpenAiCompatible({
        baseUrl: "https://example.com/v1",
        apiKey: "k",
        model: "m",
        messages: [{ role: "user", content: "hi" }],
        fetchImpl: async () => new Response("Unauthorized", { status: 401 }),
      }),
    ).rejects.toThrow();
  });

  it("请求体含 Authorization Bearer 与 model", async () => {
    let captured: { url: string; headers: Headers; body: unknown } | null = null;
    await runOpenAiCompatible({
      baseUrl: "https://example.com/v1",
      apiKey: "sk-test-123",
      model: "model-x",
      messages: [{ role: "user", content: "hi" }],
      fetchImpl: async (url, init) => {
        captured = { url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
        return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
      },
    });
    expect(captured?.url).toBe("https://example.com/v1/chat/completions");
    expect(captured?.headers.get("Authorization")).toBe("Bearer sk-test-123");
    expect(captured?.body).toMatchObject({ model: "model-x", messages: [{ role: "user", content: "hi" }] });
  });
});

describe("groq 与自托管 ollama provider", () => {
  async function withFetch<T>(
    impl: (url: string, init?: RequestInit) => Response | Promise<Response>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => impl(String(url), init));
    try {
      return await fn();
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  }

  it("getConfigs.ready：groq 有 key 即可（默认地址），ollama 有 URL 无 key 也可", async () => {
    const key = await signupAndKey("llm-ready@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "groq", apiKey: "gsk_ready" });
    await c.llm.setProviderConfig({ provider: "ollama", baseUrl: "https://ollama.example.com" });
    const cfg = await c.llm.getConfigs();
    const byId = Object.fromEntries(cfg.providers.map((p) => [p.provider, p]));
    expect(byId.groq).toMatchObject({ baseUrl: null, apiKeyConfigured: true, ready: true });
    expect(byId.ollama).toMatchObject({ baseUrl: "https://ollama.example.com", apiKeyConfigured: false, ready: true });
  });

  it("listModels groq：默认地址 /models + Bearer，过滤语音/安全分类模型，读取 context_window", async () => {
    const key = await signupAndKey("llm-groq-list@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "groq", apiKey: "gsk_list" });
    const { models } = await withFetch(
      (url, init) => {
        expect(url).toBe("https://api.groq.com/openai/v1/models");
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer gsk_list");
        return Response.json({
          object: "list",
          data: [
            { id: "llama-3.1-8b-instant", object: "model", owned_by: "Meta", context_window: 131072 },
            { id: "whisper-large-v3", object: "model", owned_by: "OpenAI", context_window: 448 },
            { id: "playai-tts", object: "model", owned_by: "PlayAI", context_window: 8192 },
            { id: "meta-llama/llama-prompt-guard-2-86m", object: "model", owned_by: "Meta", context_window: 512 },
          ],
        });
      },
      () => c.llm.listModels({ provider: "groq" }),
    );
    expect(models).toEqual([
      { id: "llama-3.1-8b-instant", name: "llama-3.1-8b-instant", kind: "chat", contextLength: 131072, pricing: null },
    ]);
  });

  it("listModels ollama 无 key：/api/tags 且不带 Authorization", async () => {
    const key = await signupAndKey("llm-ollama-list@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "ollama", baseUrl: "https://ollama.example.com/" });
    const { models } = await withFetch(
      (url, init) => {
        expect(url).toBe("https://ollama.example.com/api/tags");
        expect(new Headers(init?.headers).has("Authorization")).toBe(false);
        return Response.json({ models: [{ name: "llama3.2:3b" }, { name: "nomic-embed-text:latest" }] });
      },
      () => c.llm.listModels({ provider: "ollama" }),
    );
    expect(models.map((m) => [m.id, m.kind])).toEqual([
      ["llama3.2:3b", "chat"],
      ["nomic-embed-text:latest", "embedding"],
    ]);
  });

  it("ollama 有 key 时作为 Bearer 发送（令牌校验代理）", async () => {
    const key = await signupAndKey("llm-ollama-key@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "ollama", baseUrl: "https://ollama.example.com", apiKey: "proxy-token" });
    await withFetch(
      (_url, init) => {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer proxy-token");
        return Response.json({ models: [] });
      },
      () => c.llm.listModels({ provider: "ollama" }),
    );
  });

  it("ollama 未配置 Base URL：listModels 抛错，testProvider ok:false", async () => {
    const key = await signupAndKey("llm-ollama-nourl@test.com");
    const c = await caller(key);
    await expect(c.llm.listModels({ provider: "ollama" })).rejects.toThrow("not configured");
    const r = await c.llm.testProvider({ provider: "ollama" });
    expect(r).toMatchObject({ ok: false, message: "Base URL not configured for this provider" });
  });

  it("testProvider groq 通过拉模型列表验证（不依赖特定模型）", async () => {
    const key = await signupAndKey("llm-groq-test@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "groq", apiKey: "gsk_t" });
    const r = await withFetch(
      (url) => {
        expect(url).toBe("https://api.groq.com/openai/v1/models");
        return Response.json({ data: [{ id: "llama-3.1-8b-instant" }, { id: "qwen/qwen3-32b" }] });
      },
      () => c.llm.testProvider({ provider: "groq" }),
    );
    expect(r.ok).toBe(true);
    expect(r.message).toContain("2");
  });

  it("testProvider groq key 无效 → ok:false + 401", async () => {
    const key = await signupAndKey("llm-groq-401@test.com");
    const c = await caller(key);
    await c.llm.setProviderConfig({ provider: "groq", apiKey: "gsk_bad" });
    const r = await withFetch(
      () => new Response("Invalid API Key", { status: 401 }),
      () => c.llm.testProvider({ provider: "groq" }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toContain("401");
  });

  it("未知 provider 被拒绝", async () => {
    const key = await signupAndKey("llm-bad-provider@test.com");
    const c = await caller(key);
    await expect(
      c.llm.setProviderConfig({ provider: "not-a-provider" as "groq", apiKey: "x" }),
    ).rejects.toThrow();
  });
});
