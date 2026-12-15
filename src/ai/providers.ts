// LLM provider registry: the one place that knows each provider's endpoints,
// defaults and auth rules. "workers-ai" goes through the AI binding; every other
// provider speaks the OpenAI-compatible chat API over HTTP.
//
// Adding a provider: add it here, to the CHECK in a new user_llm_config migration,
// and to PROVIDER_META + i18n "ai.provider.<id>" in the dashboard.
import { decryptSecret } from "../auth/secret-box.js";

export const PROVIDER_IDS = ["workers-ai", "openrouter", "ollama-cloud", "groq", "ollama"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export type RemoteProviderId = Exclude<ProviderId, "workers-ai">;

export type RemoteProviderSpec = {
  /** null → the user must supply a Base URL. */
  defaultBaseUrl: string | null;
  /** Chat completions path, relative to the Base URL. */
  chatEndpoint: string;
  /** "openai": GET {base}/models; "ollama": GET {base}/api/tags. */
  modelList: "openai" | "ollama";
  apiKeyRequired: boolean;
  /** Per chat request. */
  timeoutMs: number;
  /**
   * How llm.testProvider checks the connection. "chat" sends a ping to a fixed model;
   * "models" lists models, which proves URL + key without assuming any model exists.
   */
  testVia: "chat" | "models";
};

export const REMOTE_PROVIDERS: Record<RemoteProviderId, RemoteProviderSpec> = {
  openrouter: {
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    chatEndpoint: "chat/completions",
    modelList: "openai",
    apiKeyRequired: true,
    timeoutMs: 60_000,
    testVia: "chat",
  },
  // Ollama Cloud's OpenAI-compatible endpoint is /v1/chat/completions (bare /chat/completions 404s).
  "ollama-cloud": {
    defaultBaseUrl: "https://ollama.com",
    chatEndpoint: "v1/chat/completions",
    modelList: "ollama",
    apiKeyRequired: true,
    timeoutMs: 60_000,
    testVia: "chat",
  },
  groq: {
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    chatEndpoint: "chat/completions",
    modelList: "openai",
    apiKeyRequired: true,
    timeoutMs: 60_000,
    testVia: "models",
  },
  // Self-hosted Ollama. The Worker runs on Cloudflare, so localhost is unreachable:
  // the Base URL must be public (e.g. a Cloudflare Tunnel). The key is optional and
  // is sent as a Bearer token, for a token-checking proxy in front of Ollama.
  // Local hardware is often slow, hence the longer timeout.
  ollama: {
    defaultBaseUrl: null,
    chatEndpoint: "v1/chat/completions",
    modelList: "ollama",
    apiKeyRequired: false,
    timeoutMs: 180_000,
    testVia: "models",
  },
};

export function isRemoteProvider(p: string): p is RemoteProviderId {
  return Object.prototype.hasOwnProperty.call(REMOTE_PROVIDERS, p);
}

export type ProviderConfigRow = { base_url: string | null; api_key_enc: string | null };

/** Whether a stored config has everything needed to call the provider (secret aside). */
export function isProviderReady(provider: ProviderId, row: ProviderConfigRow | null): boolean {
  if (provider === "workers-ai") return true;
  if (!row) return false;
  const spec = REMOTE_PROVIDERS[provider];
  if (spec.apiKeyRequired && !row.api_key_enc) return false;
  return !!(row.base_url ?? spec.defaultBaseUrl);
}

export type ProviderConnection = {
  provider: RemoteProviderId;
  spec: RemoteProviderSpec;
  baseUrl: string;
  apiKey: string | null;
};

export type ConnectionError = "NOT_CONFIGURED" | "NO_API_KEY" | "NO_BASE_URL" | "NO_SECRET";

/** Load and decrypt a user's connection settings for one remote provider. */
export async function loadProviderConnection(
  db: D1Database,
  userId: string,
  provider: RemoteProviderId,
  llmConfigKey: string | undefined,
): Promise<{ ok: true; conn: ProviderConnection } | { ok: false; error: ConnectionError }> {
  const spec = REMOTE_PROVIDERS[provider];
  const row = await db
    .prepare("SELECT base_url, api_key_enc FROM user_llm_config WHERE user_id = ? AND provider = ?")
    .bind(userId, provider)
    .first<ProviderConfigRow>();
  if (!row) return { ok: false, error: spec.apiKeyRequired ? "NO_API_KEY" : "NOT_CONFIGURED" };
  if (spec.apiKeyRequired && !row.api_key_enc) return { ok: false, error: "NO_API_KEY" };
  const baseUrl = row.base_url ?? spec.defaultBaseUrl;
  if (!baseUrl) return { ok: false, error: "NO_BASE_URL" };
  let apiKey: string | null = null;
  if (row.api_key_enc) {
    if (!llmConfigKey) return { ok: false, error: "NO_SECRET" };
    apiKey = await decryptSecret(row.api_key_enc, llmConfigKey);
  }
  return { ok: true, conn: { provider, spec, baseUrl, apiKey } };
}
