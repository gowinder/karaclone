import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { publicProcedure, protectedProcedure, router } from "../base.js";
import { hashPassword } from "../../auth/password.js";
import { insertUser } from "../../db/users.js";
import { zUpdateUserSettingsSchema, zUserSettingsSchema, type UserSettings } from "../../contracts/users.js";
import { LocalizedError } from "../../i18n/server.js";

const defaultSettings: UserSettings = {
  bookmarkClickAction: "open_original_link",
  archiveDisplayBehaviour: "show",
  timezone: "Asia/Shanghai",
  backupsEnabled: false,
  backupsFrequency: "weekly",
  backupsRetentionDays: 7,
  readerFontSize: null,
  readerLineHeight: null,
  readerFontFamily: null,
  autoTaggingEnabled: true,
  autoSummarizationEnabled: false,
  tagStyle: "lowercase-spaces",
  curatedTagIds: null,
  inferredTagLang: "zh-CN",
};

/**
 * The name to store for a time zone, or null if the runtime doesn't know it. ICU resolves
 * some current names to old aliases (Asia/Kolkata → Asia/Calcutta), so the user's own
 * name is kept; ICU's spelling is used only when it differs by case (utc → UTC).
 */
export function canonicalTimeZone(input: string): string | null {
  const tz = input.trim();
  if (!tz || tz.length > 64) return null;
  try {
    const resolved = new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
    return resolved.toLowerCase() === tz.toLowerCase() ? resolved : tz;
  } catch {
    return null;
  }
}

async function loadSettings(db: D1Database, userId: string): Promise<UserSettings> {
  const row = await db.prepare("SELECT settings FROM user_settings WHERE user_id = ?").bind(userId).first<{ settings: string }>();
  if (!row) return { ...defaultSettings };
  let stored: unknown = {};
  try {
    stored = JSON.parse(row.settings);
  } catch {
    /* corrupt row → defaults */
  }
  // Ignore any stored field that no longer validates, field by field.
  const merged: Record<string, unknown> = { ...defaultSettings };
  const shape = zUserSettingsSchema.shape as Record<string, z.ZodType>;
  for (const [k, v] of Object.entries(stored && typeof stored === "object" ? stored : {})) {
    if (k in shape && shape[k]!.safeParse(v).success) merged[k] = v;
  }
  return merged as UserSettings;
}

const zSignUpSchema = z
  .object({
    name: z.string().min(1).max(100),
    email: z.string().email(),
    password: z.string().min(8).max(100),
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
  });

export const usersRouter = router({
  whoami: protectedProcedure.query(({ ctx }) => ({
    id: ctx.user.id,
    name: ctx.user.name,
    email: ctx.user.email,
    image: null,
    localUser: true,
  })),
  settings: protectedProcedure.output(zUserSettingsSchema).query(({ ctx }) => loadSettings(ctx.env.DB, ctx.user.id)),
  updateSettings: protectedProcedure.input(zUpdateUserSettingsSchema).mutation(async ({ input, ctx }) => {
    const changes: Record<string, unknown> = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    if (Object.keys(changes).length === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "No settings provided" });
    }
    if (typeof changes.timezone === "string") {
      const tz = canonicalTimeZone(changes.timezone);
      if (!tz) {
        const cause = new LocalizedError("server.settings.badTimezone", { tz: changes.timezone.slice(0, 64) });
        throw new TRPCError({ code: "BAD_REQUEST", message: cause.message, cause });
      }
      changes.timezone = tz;
    }
    const current = await loadSettings(ctx.env.DB, ctx.user.id);
    const next: Record<string, unknown> = {};
    for (const k of Object.keys(current) as (keyof UserSettings)[]) {
      const v = k in changes ? changes[k] : current[k];
      if (JSON.stringify(v) !== JSON.stringify(defaultSettings[k])) next[k] = v; // keep only overrides
    }
    await ctx.env.DB.prepare(
      "INSERT INTO user_settings (user_id, settings, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at",
    )
      .bind(ctx.user.id, JSON.stringify(next), Date.now())
      .run();
  }),
  create: publicProcedure
    .input(zSignUpSchema)
    .output(
      z.object({
        id: z.string(),
        name: z.string(),
        email: z.string(),
        role: z.enum(["user", "admin"]).nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const existing = await ctx.env.DB.prepare("SELECT id FROM users WHERE email = ?")
        .bind(input.email)
        .first();
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: "User with this email already exists" });
      }
      const { hash, salt } = await hashPassword(input.password);
      const id = crypto.randomUUID();
      await insertUser(ctx.env.DB, {
        id,
        name: input.name,
        email: input.email,
        passwordHash: hash,
        passwordSalt: salt,
      });
      return { id, name: input.name, email: input.email, role: "user" };
    }),
  deleteAccount: protectedProcedure.mutation(() => {
    throw new TRPCError({ code: "FORBIDDEN", message: "NOT_IMPLEMENTED_IN_PHASE0" });
  }),
  changePassword: protectedProcedure.mutation(() => {
    throw new TRPCError({ code: "FORBIDDEN", message: "NOT_IMPLEMENTED_IN_PHASE0" });
  }),
});
