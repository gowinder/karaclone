// users.settings / users.updateSettings (spec §14.7): defaults, partial updates that
// persist, time zone validation, and per-user isolation.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { createContext } from "../src/trpc/context";
import { appRouter } from "../src/trpc/router";
import { sha256Hex } from "../src/auth/api-key";
import { zUserSettingsSchema } from "../src/contracts/users";

let seq = 0;
async function seedUser(prefix: string) {
  const n = ++seq;
  const userId = `us_${prefix}_${n}`;
  const keyId = (`8${n}`.padStart(4, "0") + "ff11ee22dd33cc44bb55").slice(0, 20);
  const secret = `${keyId}444444444444`;
  await env.DB.prepare("INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)").bind(userId, "S", `${userId}@test.com`, Date.now()).run();
  await env.DB.prepare("INSERT INTO api_keys (id, user_id, key_id, secret_hash, name, scope, created_at) VALUES (?, ?, ?, ?, ?, 'fullaccess', ?)")
    .bind(`ak_${userId}`, userId, keyId, await sha256Hex(secret), "k", Date.now())
    .run();
  const ctx = await createContext({
    env: env as unknown as Env,
    req: new Request("https://example.com/", { headers: { Authorization: `Bearer ak2_${keyId}_${secret}`, "Accept-Language": "en" } }),
    executionCtx: { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
  });
  return { userId, c: appRouter.createCaller(ctx) };
}

async function error(p: Promise<unknown>) {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof TRPCError ? `${e.code}: ${e.message}` : String(e);
  }
}

describe("users.updateSettings", () => {
  it("starts from the defaults and persists a time zone change", async () => {
    const { c } = await seedUser("tz");
    const before = await c.users.settings();
    expect(zUserSettingsSchema.parse(before)).toEqual(before);
    expect(before.timezone).toBe("Asia/Shanghai");
    expect(await c.users.updateSettings({ timezone: "Asia/Kolkata" })).toBeUndefined();
    expect(await c.users.settings()).toEqual({ ...before, timezone: "Asia/Kolkata" });
  });

  it("partial updates keep earlier changes; setting a default value back stores no override", async () => {
    const { userId, c } = await seedUser("partial");
    await c.users.updateSettings({ timezone: "Europe/London" });
    await c.users.updateSettings({ archiveDisplayBehaviour: "hide", readerFontSize: 18 });
    expect(await c.users.settings()).toMatchObject({ timezone: "Europe/London", archiveDisplayBehaviour: "hide", readerFontSize: 18 });
    await c.users.updateSettings({ timezone: "Asia/Shanghai", readerFontSize: null });
    const row = await env.DB.prepare("SELECT settings FROM user_settings WHERE user_id = ?").bind(userId).first<{ settings: string }>();
    expect(JSON.parse(row!.settings)).toEqual({ archiveDisplayBehaviour: "hide" });
  });

  it("validates the time zone and stores its canonical spelling", async () => {
    const { c } = await seedUser("valid");
    expect(await error(c.users.updateSettings({ timezone: "Mars/Olympus_Mons" }))).toBe("BAD_REQUEST: Unknown time zone: Mars/Olympus_Mons");
    await c.users.updateSettings({ timezone: "utc" });
    expect((await c.users.settings()).timezone).toBe("UTC");
    expect(await error(c.users.updateSettings({}))).toBe("BAD_REQUEST: No settings provided");
    expect(await error(c.users.updateSettings({ backupsRetentionDays: 0 } as never))).toMatch(/^BAD_REQUEST/);
  });

  it("keeps current zone names that ICU knows by an older alias", async () => {
    const { c } = await seedUser("alias");
    for (const tz of ["Asia/Kolkata", "Europe/Kyiv", "America/Argentina/Buenos_Aires"]) {
      await c.users.updateSettings({ timezone: tz });
      expect((await c.users.settings()).timezone).toBe(tz);
    }
  });

  it("is localized for the dashboard", async () => {
    await seedUser("zh");
    const n = seq;
    const keyId = (`8${n}`.padStart(4, "0") + "ff11ee22dd33cc44bb55").slice(0, 20);
    const { SELF } = await import("cloudflare:test");
    const res = await SELF.fetch("https://example.com/api/trpc/users.updateSettings?batch=1", {
      method: "POST",
      headers: { Authorization: `Bearer ak2_${keyId}_${keyId}444444444444`, "Accept-Language": "zh-CN", "content-type": "application/json" },
      body: JSON.stringify({ 0: { json: { timezone: "Nowhere/City" } } }),
    });
    expect(res.status).toBe(400);
    const [item] = (await res.json()) as [{ error: { json: { message: string } } }];
    expect(item.error.json.message).toBe("未知时区：Nowhere/City");
  });

  it("is per user, and a corrupt stored value falls back to the default", async () => {
    const a = await seedUser("iso_a");
    const b = await seedUser("iso_b");
    await a.c.users.updateSettings({ timezone: "America/New_York" });
    expect((await b.c.users.settings()).timezone).toBe("Asia/Shanghai");
    await env.DB.prepare("UPDATE user_settings SET settings = ? WHERE user_id = ?")
      .bind(JSON.stringify({ timezone: "America/New_York", bookmarkClickAction: "explode" }), a.userId)
      .run();
    expect(await a.c.users.settings()).toMatchObject({ timezone: "America/New_York", bookmarkClickAction: "open_original_link" });
  });
});
