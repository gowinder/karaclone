// Dashboard locales. To add a language: drop a new <code>.json next to en.json
// with the same keys (test/i18n.test.ts enforces parity) and register it below.
// Order here is the order shown in the language picker; "en" is the fallback.
import en from "./en.json" with { type: "json" };
import zhCN from "./zh-CN.json" with { type: "json" };

export type Messages = Record<string, string>;

export const DEFAULT_LOCALE = "en";

export const LOCALES: Record<string, Messages> = {
  en,
  "zh-CN": zhCN,
};
