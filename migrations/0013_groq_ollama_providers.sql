-- Add the groq and self-hosted ollama providers. SQLite cannot alter a CHECK
-- constraint, so rebuild user_llm_config (same shape as 0008) with the wider list.
-- Keep this list in sync with PROVIDER_IDS in src/ai/providers.ts.

CREATE TABLE user_llm_config_new (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('workers-ai', 'openrouter', 'ollama-cloud', 'groq', 'ollama')),
  base_url TEXT,
  api_key_enc TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider)
);

INSERT INTO user_llm_config_new (user_id, provider, base_url, api_key_enc, updated_at)
  SELECT user_id, provider, base_url, api_key_enc, updated_at FROM user_llm_config;

DROP TABLE user_llm_config;
ALTER TABLE user_llm_config_new RENAME TO user_llm_config;
