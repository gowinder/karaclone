import { z } from "zod";
import { protectedProcedure, router } from "../base.js";
import { encryptSecret } from "../../auth/secret-box.js";
import { listProviderModels } from "../../ai/model-list.js";
import { runOpenAiCompatible } from "../../ai/openai-compatible.js";
import {
  PROVIDER_IDS,
  isProviderReady,
  loadProviderConnection,
  type ConnectionError,
  type ProviderId,
} from "../../ai/providers.js";
import { LocalizedError, translate } from "../../i18n/server.js";

const DEFAULT_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

const zProviderSchema = z.enum(PROVIDER_IDS);

// Locale keys for why a provider can't be called (src/i18n/*.json, "server.llm.*").
// NOT_CONFIGURED only happens for providers without a required key, i.e. a missing Base URL.
const CONNECTION_ERROR_KEY: Record<ConnectionError, string> = {
  NOT_CONFIGURED: "server.llm.noBaseUrl",
  NO_API_KEY: "server.llm.noApiKey",
  NO_BASE_URL: "server.llm.noBaseUrl",
  NO_SECRET: "server.llm.noSecret",
};

const zProviderConfigSchema = z.object({
  provider: zProviderSchema,
  baseUrl: z.string().url().optional(),
  apiKey: z.string().min(1).optional(),
});

const zSetSelectionSchema = z.object({
  chatProvider: zProviderSchema,
  chatModel: z.string().min(1),
  embeddingProvider: zProviderSchema.optional(),
  embeddingModel: z.string().min(1).optional(),
});

const zModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["chat", "embedding"]),
  contextLength: z.number().nullable(),
  pricing: z.object({ prompt: z.string().nullable(), completion: z.string().nullable() }).nullable(),
});

export const llmRouter = router({
  getConfigs: protectedProcedure
    .output(
      z.object({
        providers: z.array(
          z.object({
            provider: zProviderSchema,
            baseUrl: z.string().nullable(),
            apiKeyConfigured: z.boolean(),
            /** Has what it needs to be called (key if required, Base URL). */
            ready: z.boolean(),
          }),
        ),
        selection: z.object({
          chatProvider: zProviderSchema,
          chatModel: z.string(),
          embeddingProvider: zProviderSchema.nullable(),
          embeddingModel: z.string().nullable(),
        }),
      }),
    )
    .query(async ({ ctx }) => {
      const rows = await ctx.env.DB.prepare("SELECT provider, base_url, api_key_enc FROM user_llm_config WHERE user_id = ?")
        .bind(ctx.user.id)
        .all<{ provider: string; base_url: string | null; api_key_enc: string | null }>();
      const providers = (rows.results ?? []).map((r) => ({
        provider: r.provider as ProviderId,
        baseUrl: r.base_url,
        apiKeyConfigured: !!r.api_key_enc,
        ready: isProviderReady(r.provider as ProviderId, r),
      }));
      const sel = await ctx.env.DB.prepare("SELECT chat_provider, chat_model, embedding_provider, embedding_model FROM user_llm_selection WHERE user_id = ?")
        .bind(ctx.user.id)
        .first<{ chat_provider: string; chat_model: string; embedding_provider: string | null; embedding_model: string | null }>();
      return {
        providers,
        selection: {
          chatProvider: (sel?.chat_provider ?? "workers-ai") as ProviderId,
          chatModel: sel?.chat_model ?? DEFAULT_MODEL,
          embeddingProvider: (sel?.embedding_provider ?? null) as ProviderId | null,
          embeddingModel: sel?.embedding_model ?? null,
        },
      };
    }),
  setProviderConfig: protectedProcedure
    .input(zProviderConfigSchema)
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const secret = ctx.env.LLM_CONFIG_KEY;
      if (!secret) throw new Error("LLM_CONFIG_KEY not configured");
      const apiKeyEnc = input.apiKey ? await encryptSecret(input.apiKey, secret) : null;
      const now = Date.now();
      await ctx.env.DB.prepare(
        `INSERT INTO user_llm_config (user_id, provider, base_url, api_key_enc, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, provider) DO UPDATE SET
           base_url = excluded.base_url,
           api_key_enc = COALESCE(excluded.api_key_enc, user_llm_config.api_key_enc),
           updated_at = excluded.updated_at`,
      )
        .bind(ctx.user.id, input.provider, input.baseUrl ?? null, apiKeyEnc, now)
        .run();
      return { success: true };
    }),
  setSelection: protectedProcedure
    .input(zSetSelectionSchema)
    .output(z.object({ success: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const now = Date.now();
      await ctx.env.DB.prepare(
        `INSERT INTO user_llm_selection (user_id, chat_provider, chat_model, embedding_provider, embedding_model, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           chat_provider = excluded.chat_provider,
           chat_model = excluded.chat_model,
           embedding_provider = excluded.embedding_provider,
           embedding_model = excluded.embedding_model,
           updated_at = excluded.updated_at`,
      )
        .bind(
          ctx.user.id,
          input.chatProvider,
          input.chatModel,
          input.embeddingProvider ?? null,
          input.embeddingModel ?? null,
          now,
        )
        .run();
      return { success: true };
    }),
  listModels: protectedProcedure
    .input(z.object({ provider: zProviderSchema }))
    .output(z.object({ models: z.array(zModelSchema) }))
    .query(async ({ input, ctx }) => {
      if (input.provider === "workers-ai") {
        return {
          models: [
            { id: "@cf/meta/llama-3.1-8b-instruct-fast", name: "Llama 3.1 8B Instruct (Fast)", kind: "chat" as const, contextLength: null, pricing: null },
          ],
        };
      }
      const loaded = await loadProviderConnection(ctx.env.DB, ctx.user.id, input.provider, ctx.env.LLM_CONFIG_KEY);
      if (!loaded.ok) throw new LocalizedError(CONNECTION_ERROR_KEY[loaded.error]);
      const { baseUrl, apiKey } = loaded.conn;
      const models = await listProviderModels(input.provider, baseUrl, apiKey);
      return { models };
    }),

  testProvider: protectedProcedure
    .input(z.object({ provider: zProviderSchema }))
    .output(
      z.object({
        ok: z.boolean(),
        message: z.string(),
        latencyMs: z.number().nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (input.provider === "workers-ai") {
        return { ok: true, message: translate(ctx.locale, "server.llm.workersAiNoTest"), latencyMs: null };
      }
      const loaded = await loadProviderConnection(ctx.env.DB, ctx.user.id, input.provider, ctx.env.LLM_CONFIG_KEY);
      if (!loaded.ok) {
        return { ok: false, message: translate(ctx.locale, CONNECTION_ERROR_KEY[loaded.error]), latencyMs: null };
      }
      const { baseUrl, apiKey, spec } = loaded.conn;
      const started = Date.now();
      try {
        if (spec.testVia === "models") {
          // 拉模型列表即可验证 URL 可达 + key 有效，且不依赖任何特定模型存在
          const models = await listProviderModels(input.provider, baseUrl, apiKey);
          return { ok: true, message: translate(ctx.locale, "server.llm.testOkModels", { count: models.length }), latencyMs: Date.now() - started };
        }
        // 最小调用：发一条 ping 消息，验证 URL 可达 + key 有效
        await runOpenAiCompatible({
          baseUrl,
          apiKey,
          model: "gpt-oss:120b",
          messages: [{ role: "user", content: "ping" }],
          endpoint: spec.chatEndpoint,
        });
        return { ok: true, message: translate(ctx.locale, "server.llm.testOk"), latencyMs: Date.now() - started };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, message: msg.slice(0, 300), latencyMs: Date.now() - started };
      }
    }),
});
