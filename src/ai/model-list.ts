// Provider 模型列表拉取：统一为 {id, name, kind, pricing}。
// kind: "chat" | "embedding"（karakeep 需要 LLM + Embedding 两个模型）。
// 列表格式由 providers.ts 的 spec.modelList 决定：
//   "openai" → GET {base}/models（OpenRouter、Groq）
//   "ollama" → GET {base}/api/tags（Ollama Cloud、自托管 Ollama）
import { REMOTE_PROVIDERS, type RemoteProviderId } from "./providers.js";

export type ProviderModel = {
  id: string;
  name: string;
  kind: "chat" | "embedding";
  contextLength: number | null;
  pricing: { prompt: string | null; completion: string | null } | null;
};

// Models that show up in OpenAI-style lists but can't do the tagging job: speech/TTS
// (Groq's whisper, orpheus, playai-tts) can't chat at all, and safety classifiers
// (llama-guard, prompt-guard) only answer "safe"/"unsafe". Hide them from the picker.
const NON_TEXT_MODEL = /whisper|(^|[-/])tts|orpheus|playai|guard/i;

export async function listProviderModels(
  provider: RemoteProviderId,
  baseUrl: string,
  apiKey: string | null,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<ProviderModel[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = baseUrl.replace(/\/$/, "");
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

  if (REMOTE_PROVIDERS[provider].modelList === "openai") {
    const res = await fetchImpl(`${base}/models`, { headers });
    if (!res.ok) throw new Error(`Model list failed: ${res.status}`);
    const data = (await res.json()) as {
      data?: {
        id: string;
        name?: string;
        context_length?: number;
        context_window?: number; // Groq
        pricing?: { prompt?: string; completion?: string };
      }[];
    };
    return (data.data ?? [])
      .filter((m) => !NON_TEXT_MODEL.test(m.id))
      .map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        kind: /embed/i.test(m.id) ? ("embedding" as const) : ("chat" as const),
        contextLength: m.context_length ?? m.context_window ?? null,
        pricing: m.pricing
          ? { prompt: m.pricing.prompt ?? null, completion: m.pricing.completion ?? null }
          : null,
      }));
  }

  // ollama：/api/tags，capabilities 含 "embedding" 判定
  const res = await fetchImpl(`${base}/api/tags`, { headers });
  if (!res.ok) throw new Error(`Model list failed: ${res.status}`);
  const data = (await res.json()) as {
    models?: { name?: string; model?: string; capabilities?: string[] }[];
  };
  return (data.models ?? []).map((m) => {
    const id = m.name ?? m.model ?? "";
    const caps = m.capabilities ?? [];
    const kind = caps.includes("embedding") || /embed/i.test(id) ? ("embedding" as const) : ("chat" as const);
    return { id, name: id, kind, contextLength: null, pricing: null };
  });
}
