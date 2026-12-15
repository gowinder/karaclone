# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

KaraClone is a Cloudflare Worker (free tier) that reimplements the subset of Karakeep's **internal tRPC API** needed by two pinned official clients: Karakeep Mobile 1.11.0 and Browser Extension 1.2.11 (pins and package hashes in `config/phase0/client-lock.json`). Wire compatibility with those clients is the main constraint: response shapes, error codes, and procedure names must match what the clients expect, not what seems cleanest. `KARACLONE_SPEC.md` (Chinese) is the authoritative product/tech spec, with requirement IDs like S-01…; plans must map to it and must not widen scope without updating the spec. Code comments and test names are mostly in Chinese.

## Commands

```bash
npm run typecheck                 # tsc --noEmit
npm test                          # vitest run --max-workers=1 --no-isolate (all suites)
npx vitest run test/bookmarks-trpc.test.ts          # single file
npx vitest run test/bookmarks-trpc.test.ts -t "createBookmark"   # single test by name
npx vitest run --project node     # only the node-env script tests
npx vitest run --project workers  # only the workerd-env tests
npm run cf:types                  # regenerate worker-configuration.d.ts from wrangler.jsonc
npm run d1:migrate:remote         # apply migrations to remote D1
npm run deploy                    # wrangler deploy --strict
npx wrangler deploy --env test --strict                          # isolated test instance (karaclone-test)
npx wrangler d1 migrations apply karaclone-test --env test --remote
```

The `test` env in `wrangler.jsonc` must repeat every binding and var, because wrangler envs don't inherit them. The queue handler in `src/index.ts` dispatches on the queue-name suffix (`-import`, `-enrichment-dlq`), so a new env only has to keep those suffixes.

Tests must run serially (`maxWorkers: 1`, `noIsolate`): the workers suites share one D1 instance.

The workers project needs Cloudflare credentials, either `wrangler login` or `CLOUDFLARE_API_TOKEN` (for example `export $(grep -E '^CLOUDFLARE_' .env.deploy | xargs)`). The `AI` binding is remote-only, so the pool opens a remote proxy session at startup, and without credentials no workers test runs. `LLM_CONFIG_KEY` is injected as a test-only binding in `vitest.config.ts`.

## Test setup

`vitest.config.ts` defines two projects:
- **node**: an explicit list of tests for `scripts/phase0/*.mjs` (filesystem, external binaries such as apksigner/unzip). A new test of that kind must be added to the `nodeTests` array.
- **workers**: everything else, run in workerd via `@cloudflare/vitest-plugin` with the real bindings from `wrangler.jsonc`. `test/apply-migrations.ts` applies every `migrations/*.sql` file to D1 before tests (through the test-only `TEST_MIGRATIONS` binding, typed in `test/env.d.ts`).

The usual pattern for tRPC tests: seed a user plus an `api_keys` row (with `sha256Hex(secret)`), build a `Request` with `Authorization: Bearer ak2_<keyId>_<secret>`, call `createContext`, then `appRouter.createCaller(ctx)`. See `test/bookmarks-trpc.test.ts`. Because state persists across files, seed with `INSERT OR IGNORE` and use unique IDs.

## Architecture

**Entry (`src/index.ts`)** has three handlers:
- `fetch`: a hand-ordered router. CORS preflight → phase-0 probe/capture control endpoints → `/api/trpc` (tRPC fetch adapter, CORS headers merged after) → `/api/health`, `/api/version` → dashboard `/` and `/dashboard` → `/dashboard/preview/:id` → `/api/assets` (R2) → JSON 404 for `/api/*`.
- `queue`: dispatches on `batch.queue` name to the DLQ, import, or enrichment consumer. Queue names are hard-coded here and must match `wrangler.jsonc`.
- `scheduled`: an hourly cron (`src/queue/cron.ts`) re-drives stale enrichment jobs.

**tRPC (`src/trpc/`)**: `base.ts` creates tRPC with the **superjson** transformer (required by the clients). Every procedure, including `publicProcedure`, goes through `captureMiddleware`, which records input/output *shapes* to D1 when a phase-0 capture session is enabled. `protectedProcedure` requires `ctx.user`, which `context.ts` resolves from a `Bearer ak2_...` API key (`src/auth/api-key.ts`). Per-domain routers live in `src/trpc/routers/` and are combined in `router.ts`. Several routers (lists, highlights, rules) exist mainly so the clients don't break.

**Contracts (`src/contracts/`)**: zod schemas for the client-facing wire shapes. They are tested in `test/contracts.test.ts` and `test/http-compat.test.ts`. Change them only when the pinned clients need the change.

**Save → enrich flow**: `bookmarks.createBookmark` → `src/bookmarks/service.ts` canonicalizes the URL (`src/url/canonicalize.ts`), dedupes, persists to D1 at once, inserts a job row (`src/db/jobs.ts`), and enqueues a small message (`src/queue/contracts.ts`, strict schema, under 2 KB). `src/queue/consumer.ts` takes a lease with a conditional update (idempotent), fetches page metadata (`src/bookmarks/page-meta.ts`), then tags and summarizes with the user's selected LLM. Workers AI goes through the `AI` binding; OpenRouter and Ollama Cloud go through `src/ai/openai-compatible.ts`. AI failure must never block saving or reading a bookmark. After `max_retries` the message goes to the DLQ consumer.

**Import / fix jobs**: `imports` router → `IMPORT_QUEUE` → `src/queue/import-consumer.ts`. These are resumable, checkpointed jobs (`kind=import` paginates a source Karakeep instance, capped at 500 bookmarks; `kind=fix` backfills titles and translates English tags to Chinese with the LLM). Progress is persisted so retries resume.

**Browser bookmark import (`src/import/`, spec §9.6)**: Settings → "Import from browser" takes a Chrome, Edge, Firefox or Safari bookmarks HTML export.
- **Parsing happens in the browser:** server-side parsing of a large file risks the 10 ms CPU limit. `NETSCAPE_PARSER_JS` is the parser's source as a string. The dashboard embeds it verbatim, and `test/netscape-parser.test.ts` runs the same string with `new Function`. That test is in the node project, because workerd forbids eval. Keep the string ES5 with no `${` or backticks.
- **Safari zip:** `ZIP_READER_JS` (`src/import/zip.ts`) unzips Safari's export in the browser and decompresses only the bookmarks HTML, never its other files (passwords, history). Same string-embed rules; tested in `test/zip-reader.test.ts` (node project).
- **Upload:** the dashboard sends chunks of 200 items through `imports.addBrowserImportItems` into the D1 staging table `import_items`. `import_items.status` (pending → saved → done) is the per-item checkpoint.
- **Processing:** the `browser` job handles 3 items per queue run, then re-enqueues itself with `delaySeconds: 9`. If the model is rate-limited (`isRateLimitError`), it pauses with a doubling delay instead of failing items.
- **Mapping:** folders become `human` tags, and `ADD_DATE` becomes `created_at`.

**Stalled-job watchdog (`src/queue/import-watchdog.ts`)**: the `browser`, `embed`, `previews` and `regenerate` jobs re-enqueue themselves after each run. If the runtime kills a run (CPU, memory or wall-time limit), none of our code runs and the chain silently breaks, with the job stuck at `running`. The hourly cron re-drives jobs untouched for more than 75 minutes (the longest rate-limit backoff plus a margin).

**Client search and thumbnails (spec §9.7)**: `bookmarks.searchBookmarks` (`src/search/app-search.ts`) is keyword-only over D1, with a subset of Karakeep's query language (`#tag`, `is:fav`, `url:`, `after:`…). Semantic modes are refused, as upstream does when semantic search is off. Thumbnails are `og:image` URLs stored in `bookmark_links.image_url` and sent as `content.imageUrl`; images are not downloaded. The `previews` maintenance job backfills them.

**Intranet links (`src/url/intranet.ts`)**: localhost, private IPs and LAN host names can't be reached from the Worker. They are never fetched (create, browser import, previews job, import fix) and get the human tag `intranet` via `intranetTagStatements`.

**Semantic search (`src/search/`, spec §12.4)**: dashboard only. The `semanticSearch` router is KaraClone-only, and the official clients keep `semanticSearchEnabled: false`.
- **Embeddings and index:** text is embedded with Workers AI `@cf/baai/bge-m3` (1024 dimensions) into a Vectorize index. Vector ids are bookmark ids, with `metadata.userId` used as a filter.
- **Tracking:** D1's `bookmark_embeddings` records what is indexed, with a hash of model plus text, so the index can be rebuilt from D1. Search results are re-read from D1, so stale vectors are harmless. Vectorize is eventually consistent: new vectors become queryable 1–4 minutes after upsert (measured on the test instance).
- **Query:** vector matches are cut off below `MIN_SCORE` (0.40) or more than `RELATIVE_GAP` (0.08) under the best match. Without the cutoff, every search lists every bookmark, because Vectorize always returns the topK. The thresholds come from real bge-m3 scores: relevant 0.42–0.67, unrelated 0.23–0.44. A D1 `LIKE` keyword match on title, URL, description, note, summary and tags is merged in after the vector matches, so exact words always match and new bookmarks are found before their vectors are queryable.
- **Writes:**
  - The enrichment consumer indexes each bookmark best-effort after tagging.
  - Delete removes the vector.
  - The `embed` maintenance job backfills at most 100 bookmarks per queue run, then re-enqueues itself.
- **Model is fixed for now:** Settings → Model selection shows the embedding model read-only. `user_llm_selection.embedding_*` and `llm.setSelection`'s embedding fields are kept for a future model picker but are unused. Changing the model means a new index with matching dimensions; the content hash includes the model, so the `embed` job re-embeds everything.
- **Optional:** with no `VECTORIZE` binding the feature turns itself off. Only the `test` env binds it.
- **Tests:** they use in-memory fakes for AI and Vectorize, because Vectorize is remote-only; see `test/semantic-search.test.ts`.
- **One-time setup per environment** (the metadata index must exist before any vectors are inserted):
  ```bash
  npx wrangler vectorize create karaclone-test-bookmarks --dimensions=1024 --metric=cosine
  npx wrangler vectorize create-metadata-index karaclone-test-bookmarks --property-name=userId --type=string
  ```

**LLM providers (`src/ai/providers.ts`)**: one registry holds every provider's default Base URL, chat endpoint, model-list format, whether a key is required, timeout, and how `testProvider` checks it. The providers are `workers-ai` (the AI binding), `openrouter`, `ollama-cloud`, `groq`, and `ollama` (self-hosted). Self-hosted Ollama has no default URL and needs a public one, because the Worker can't reach localhost. Its key is optional and is sent as a Bearer token, for a proxy that checks tokens. The consumer, import-fix and `llm` router all go through `loadProviderConnection`. To add a provider:
1. Add it to the registry.
2. Add a migration that widens the `user_llm_config` CHECK; SQLite needs a table rebuild, see `0013`.
3. Add it to the dashboard's `PROVIDER_META`, and add an `ai.provider.<id>` string to each locale.

**LLM config**: per-user provider configs. API keys are encrypted at rest with `src/auth/secret-box.ts`, using the `LLM_CONFIG_KEY` secret. Its PBKDF2 derivation costs more than the whole 10 ms CPU budget, so the derived key is cached per isolate; don't remove the cache. `AI_MODEL` in `wrangler.jsonc` is locked; do not change it.

**User settings**: `users.settings` / `users.updateSettings` keep only the user's overrides, as JSON in `user_settings`, merged over the defaults in `src/trpc/routers/users.ts`. A new upstream setting therefore needs no migration. The time zone is validated with `Intl`; the user's name is stored as given, because ICU maps some current names to old aliases (Asia/Kolkata → Asia/Calcutta). The dashboard renders dates in that zone (`userTz`).

**Dashboard (`src/http/dashboard.ts`)**: a single large inline HTML/CSS/JS string with no build step and no dependencies. It has its own small tRPC client (superjson handles only `Date`) and stores the API key in `localStorage`. Because the page is a TS template literal, the client JS must not contain `${` (unless it's meant as a TS interpolation) and backslash escapes need to be doubled.

**Dashboard i18n (`src/i18n/`)**: UI strings live in `en.json` (the fallback) and `zh-CN.json`, registered in `src/i18n/index.ts` and embedded in the page as `var I18N`. Static markup uses `data-i18n`, `data-i18n-placeholder` and `data-i18n-title`. JS-built markup calls `tr("key", { var })`, which fills `{var}` placeholders. It's named `tr` because callbacks already use `t` as a parameter name. To add a language, add a JSON file with the same keys and register it in `index.ts`; the language picker lists it automatically. `test/i18n.test.ts` checks that every locale has the same keys and placeholders, and that every key the page uses exists.

**Server-side i18n (`src/i18n/server.ts`)**: server messages use the same JSON files, under `server.*` keys. `ctx.locale` comes from `Accept-Language`, and the dashboard sends its selected language there; with no header, the default is English.
- **Messages returned in a response:** use `translate(ctx.locale, key, vars)`.
- **Errors:** throw `new LocalizedError(key, vars)`. The tRPC `errorFormatter` in `src/trpc/base.ts` translates it into the caller's language.
- **Text saved for later display** (`import_jobs.error`, written by queue consumers that have no request): save it with `storeMessage()`, which stores the key, and `readStoredMessage(row.error, ctx.locale)` translates it when read.
- **Messages from other systems:** an upstream server's error text or an HTTP status line is passed through untranslated.
- **Preview page:** reads `?lang=`.

Don't hard-code user-facing text in either language. `test/i18n-server.test.ts` checks that every `"server.*"` key used in `src/` exists.

**Phase 0 (`src/phase0/`, `scripts/phase0/`)**: go/no-go evidence tooling: protocol capture, queue and AI probes, remote contract replay, and client package verifiers. Evidence is written to `artifacts/phase0/` and `.phase0/` (both gitignored). The plan is `docs/superpowers/plans/2026-09-02-karaclone-phase-0-go-no-go.md`. The probe endpoints are gated by `PHASE0_CAPTURE` and require auth.

## Conventions

- Schema changes go in a new numbered `migrations/NNNN_*.sql` file. Never edit an applied migration. Tests pick up new migrations automatically.
- `worker-configuration.d.ts` is generated, so don't edit it by hand. Add extra `Env` fields (vars and secrets that `wrangler types` misses) through the global interface merge in `src/env.ts`.
- ESM with `.js` extensions in relative imports inside `src/`.
- CORS: never use `*`. Only origins in the comma-separated `ALLOWED_EXTENSION_ORIGIN` are echoed back, and only valid RFC 7230 token header names are reflected (`src/http/routes.ts`).
- D1 is the only authoritative store; KV must not hold bookmark data (spec S-09). Stay within free-tier limits (see the `KARAKEEP_CLOUDFLARE_*` audit docs).
- License is AGPL-3.0. Don't copy Karakeep source code into this repo; only the wire protocol is reproduced.
