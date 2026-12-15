// Intranet links: localhost, private-network IPs and LAN host names. The Worker runs in
// Cloudflare's network and can never reach them, so they are not fetched (no metadata or
// preview, which would only wait for a timeout); instead they get the "intranet" tag
// (attached as human, so "Regenerate AI tags" keeps it). AI tagging from the title still runs.

export const INTRANET_TAG = "intranet";

/** LAN-only DNS suffixes (RFC 6761/6762/8375, ICANN-reserved .internal, common router defaults). */
const LAN_SUFFIXES = [".localhost", ".local", ".lan", ".internal", ".intranet", ".home.arpa", ".home", ".localdomain", ".corp"];

function privateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) // CGNAT, also Tailscale
  );
}

function privateIPv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "::1" || h === "::") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mapped) return privateIPv4(mapped[1]!);
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h); // WHATWG URL form of ::ffff:a.b.c.d
  if (hexMapped) {
    const hi = parseInt(hexMapped[1]!, 16), lo = parseInt(hexMapped[2]!, 16);
    return privateIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return /^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h); // unique local fc00::/7, link-local fe80::/10
}

export function isIntranetUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  if (!host) return false;
  if (host.startsWith("[") && host.endsWith("]")) return privateIPv6(host.slice(1, -1));
  if (host === "localhost" || privateIPv4(host)) return true;
  if (!host.includes(".")) return true; // single-label name: "nas", "gitea", "router"
  return LAN_SUFFIXES.some((s) => host.endsWith(s));
}

/** Statements that create the user's "intranet" tag if needed and attach it as human. */
export function intranetTagStatements(db: D1Database, userId: string, bookmarkId: string, now = Date.now()): D1PreparedStatement[] {
  return [
    db.prepare("INSERT OR IGNORE INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), userId, INTRANET_TAG, now),
    db
      .prepare(
        `INSERT INTO bookmark_tags (bookmark_id, tag_id, attached_by, attached_at)
         SELECT ?, id, 'human', ? FROM tags WHERE user_id = ? AND name = ?
         ON CONFLICT(bookmark_id, tag_id) DO UPDATE SET attached_by = 'human'`,
      )
      .bind(bookmarkId, now, userId, INTRANET_TAG),
  ];
}
