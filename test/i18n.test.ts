import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleDashboard } from "../src/http/dashboard";
import { DEFAULT_LOCALE, LOCALES } from "../src/i18n/index";
import { PROVIDER_IDS } from "../src/ai/providers";

async function dashboardHtml(): Promise<string> {
  const res = await handleDashboard(env as unknown as Env);
  return res.text();
}

// Every key the dashboard looks up: tr("key"), data-i18n*="key", KIND_KEYS / SETTING_LABELS values.
function referencedKeys(html: string): Set<string> {
  const keys = new Set<string>();
  const patterns = [
    /\btr\("([a-zA-Z0-9_.-]*[a-zA-Z0-9_])"/g, // a trailing "." is a dynamic prefix, checked below
    /data-i18n(?:-placeholder|-title)?="([a-zA-Z0-9_.-]+)"/g,
    /"((?:job\.kind|setting\.(?:click|archive)|nav)\.[a-zA-Z0-9_]+)"/g,
  ];
  for (const re of patterns) {
    for (const m of html.matchAll(re)) keys.add(m[1]!);
  }
  return keys;
}

describe("dashboard i18n", () => {
  const base = LOCALES[DEFAULT_LOCALE]!;

  it("every locale has exactly the default locale's keys", () => {
    const expected = Object.keys(base).sort();
    for (const [code, messages] of Object.entries(LOCALES)) {
      expect(Object.keys(messages).sort(), `locale ${code}`).toEqual(expected);
    }
  });

  it("every locale has non-empty strings with the same {placeholders}", () => {
    const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [code, messages] of Object.entries(LOCALES)) {
      for (const [key, value] of Object.entries(messages)) {
        expect(value.length, `${code} ${key}`).toBeGreaterThan(0);
        expect(placeholders(value), `${code} ${key}`).toEqual(placeholders(base[key]!));
      }
    }
  });

  it("every key the dashboard uses exists", async () => {
    const html = await dashboardHtml();
    const keys = referencedKeys(html);
    expect(keys.size).toBeGreaterThan(100);
    const missing = [...keys].filter((k) => !(k in base));
    expect(missing).toEqual([]);
    for (const provider of PROVIDER_IDS) {
      expect(base).toHaveProperty([`ai.provider.${provider}`]);
    }
  });

  it("embeds all locales without breaking out of the script", async () => {
    const html = await dashboardHtml();
    expect(html).toContain('"zh-CN":{');
    expect(html).toContain(`var DEFAULT_LANG = "${DEFAULT_LOCALE}"`);
    // A raw "<" in the embedded JSON could close the <script>; it must be escaped.
    const embedded = html.slice(html.indexOf("var I18N = "), html.indexOf("var DEFAULT_LANG"));
    expect(embedded).not.toContain("<");
  });
});
