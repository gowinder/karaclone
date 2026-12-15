import { authenticateApiKey } from "../auth/api-key.js";
import { pickLocale } from "../i18n/server.js";

export type Context = {
  env: Env;
  req: Request;
  executionCtx: ExecutionContext;
  user: { id: string; name: string | null; email: string | null } | null;
  /** Locale for user-facing text, from Accept-Language (the dashboard sends its selected language). */
  locale: string;
};

export async function createContext(opts: {
  env: Env;
  req: Request;
  executionCtx: ExecutionContext;
}): Promise<Context> {
  const auth = opts.req.headers.get("Authorization");
  let user: Context["user"] = null;
  if (auth?.startsWith("Bearer ")) {
    const apiKey = auth.slice("Bearer ".length).trim();
    if (apiKey) {
      user = await authenticateApiKey(opts.env.DB, apiKey);
    }
  }
  const locale = pickLocale(opts.req.headers.get("Accept-Language"));
  return { env: opts.env, req: opts.req, executionCtx: opts.executionCtx, user, locale };
}
