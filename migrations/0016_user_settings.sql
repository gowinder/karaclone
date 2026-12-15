-- users.settings / users.updateSettings (spec §14.7). Holds only what the user changed,
-- as a JSON object of zUserSettingsSchema fields; users.settings merges it over the
-- defaults, so new settings need no migration and a missing row means "all defaults".
CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
