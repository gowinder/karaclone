import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { Context } from "./context.js";
import { captureMiddleware } from "./capture-middleware.js";
import { LocalizedError, translate } from "../i18n/server.js";

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  // Errors thrown as LocalizedError carry a locale key: answer in the caller's language.
  errorFormatter({ shape, error, ctx }) {
    const cause = error.cause;
    if (cause instanceof LocalizedError && ctx) {
      return { ...shape, message: translate(ctx.locale, cause.key, cause.vars) };
    }
    return shape;
  },
});

export const router = t.router;
export const publicProcedure = t.procedure.use(captureMiddleware);
export const protectedProcedure = t.procedure.use(captureMiddleware).use(async ({ ctx, next }) => {
  if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });
  return next({ ctx: { ...ctx, user: ctx.user } });
});
