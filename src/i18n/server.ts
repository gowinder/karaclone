// Server-side translation, sharing the dashboard's locale files (keys under "server.*").
//
// - Request-scoped text (tRPC results and errors) uses ctx.locale, picked from the
//   request's Accept-Language. The dashboard sends its selected language there.
// - Errors thrown as LocalizedError are translated into ctx.locale by the tRPC
//   errorFormatter (src/trpc/base.ts); their default .message is the fallback-locale text.
// - Text stored for later display (import_jobs.error, written from queue consumers
//   with no request) is stored as a key via storeMessage() and translated on read
//   with readStoredMessage(), so it follows the reader's language.
import { DEFAULT_LOCALE, LOCALES } from "./index.js";

export type MessageVars = Record<string, string | number>;

/** Best supported locale for an Accept-Language header (exact tag, then primary subtag). */
export function pickLocale(acceptLanguage: string | null | undefined): string {
  if (!acceptLanguage) return DEFAULT_LOCALE;
  const codes = Object.keys(LOCALES);
  const prefs = acceptLanguage
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { tag: tag.trim().toLowerCase(), q: q ? Number(q.slice(2)) : 1, index };
    })
    .filter((p) => p.tag && p.tag !== "*" && p.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const { tag } of prefs) {
    const exact = codes.find((c) => c.toLowerCase() === tag);
    if (exact) return exact;
    const primary = tag.split("-")[0];
    const loose = codes.find((c) => c.split("-")[0]!.toLowerCase() === primary);
    if (loose) return loose;
  }
  return DEFAULT_LOCALE;
}

/** Same lookup and {placeholder} rules as the dashboard's tr(). */
export function translate(locale: string, key: string, vars?: MessageVars): string {
  let s = LOCALES[locale]?.[key] ?? LOCALES[DEFAULT_LOCALE]?.[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  }
  return s;
}

/** An error whose message is a locale key, translated per request by the tRPC errorFormatter. */
export class LocalizedError extends Error {
  constructor(
    readonly key: string,
    readonly vars: MessageVars = {},
  ) {
    super(translate(DEFAULT_LOCALE, key, vars));
    this.name = "LocalizedError";
  }
}

const STORED_PREFIX = "i18n:";

/**
 * Text to persist for an error shown later. LocalizedErrors are stored as their key;
 * other errors keep their raw message (e.g. an upstream HTTP error), cut to maxRawLength.
 */
export function storeMessage(err: unknown, fallbackKey: string, maxRawLength?: number): string {
  if (err instanceof LocalizedError) return STORED_PREFIX + JSON.stringify({ key: err.key, vars: err.vars });
  if (err instanceof Error && err.message) {
    return maxRawLength === undefined ? err.message : err.message.slice(0, maxRawLength);
  }
  return STORED_PREFIX + JSON.stringify({ key: fallbackKey, vars: {} });
}

/** Inverse of storeMessage(): translate a stored key, pass raw text through. */
export function readStoredMessage(stored: string | null, locale: string): string | null {
  if (stored === null || !stored.startsWith(STORED_PREFIX)) return stored;
  try {
    const { key, vars } = JSON.parse(stored.slice(STORED_PREFIX.length)) as { key: string; vars?: MessageVars };
    return translate(locale, key, vars);
  } catch {
    return stored;
  }
}
