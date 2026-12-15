// 网页简介抓取：title / description / favicon（meta 标签解析，纯文本处理）。
// 失败一律返回 null 字段，不阻塞书签创建。

export interface PageMeta {
  title: string | null;
  description: string | null;
  favicon: string | null;
  /** Preview image (og:image / twitter:image), absolute http(s) URL. */
  image: string | null;
}

const NO_META: PageMeta = { title: null, description: null, favicon: null, image: null };
const IMAGE_META = ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"];
const MAX_IMAGE_URL = 2048;

const MAX_HTML_BYTES = 512 * 1024; // 512 KiB

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

function extractAttr(tag: string, name: string): string | null {
  const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = re.exec(tag);
  if (!m) return null;
  return decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
}

function absoluteUrl(base: string, ref: string): string | null {
  try {
    return new URL(ref, base).href;
  } catch {
    return null;
  }
}

export async function fetchPageMeta(
  url: string,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<PageMeta> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; KaraClone/0.1)" },
      redirect: "follow",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { ...NO_META };
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html")) return { ...NO_META };
    const buf = await res.arrayBuffer();
    const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(buf.slice(0, MAX_HTML_BYTES));

    let title: string | null = null;
    let description: string | null = null;
    let favicon: string | null = null;
    const images: Record<string, string> = {};

    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
    if (titleMatch) title = decodeEntities(titleMatch[1]!);

    const metaRe = /<meta[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = metaRe.exec(text)) !== null) {
      const tag = m[0];
      const name = (extractAttr(tag, "name") ?? extractAttr(tag, "property") ?? "").toLowerCase();
      const content = extractAttr(tag, "content");
      if (!content) continue;
      if (!description && (name === "description" || name === "og:description")) {
        description = content.slice(0, 300);
      }
      if (IMAGE_META.includes(name) && !images[name]) {
        const abs = absoluteUrl(res.url || url, content);
        if (abs && /^https?:\/\//i.test(abs) && abs.length <= MAX_IMAGE_URL) images[name] = abs;
      }
    }

    const iconRe = /<link[^>]*rel=["']?(?:shortcut\s+)?icon["']?[^>]*>/i;
    const iconMatch = iconRe.exec(text);
    if (iconMatch) {
      const href = extractAttr(iconMatch[0], "href");
      if (href) favicon = absoluteUrl(url, href);
    }
    if (!favicon) {
      const appleRe = /<link[^>]*rel=["']apple-touch-icon["'][^>]*>/i;
      const appleMatch = appleRe.exec(text);
      if (appleMatch) {
        const href = extractAttr(appleMatch[0], "href");
        if (href) favicon = absoluteUrl(url, href);
      }
    }

    const image = IMAGE_META.map((k) => images[k]).find((v) => !!v) ?? null;
    return { title, description, favicon, image };
  } catch {
    return { ...NO_META };
  }
}
