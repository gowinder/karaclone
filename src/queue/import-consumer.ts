// Import queue consumer：执行 import_jobs 后台导入任务。
// 消息体：{ jobId, userId, sourceUrl, apiKeyEnc }。
// 自动重试：网络/源服务器错误按 attempts 延迟重试（30s/300s/1800s），
// 重试耗尽后任务置 failed（断点保留，可手动重试续传）。
import { decryptSecret } from "../auth/secret-box.js";
import { storeMessage } from "../i18n/server.js";
import { runImportJob } from "../trpc/routers/imports.js";
import { runFixJob, runRetagJob, runTranslateJob } from "../trpc/routers/import-fix.js";
import { runEmbedJob } from "../search/embed-job.js";
import { runRegenerateTagsJob } from "./regenerate-tags-job.js";
import { runBrowserImportJob } from "../import/browser-import-job.js";
import { runRefreshPreviewsJob } from "./refresh-previews-job.js";

const RETRY_DELAYS = [30, 300, 1800] as const;

export interface ImportQueueMessage {
  jobId: string;
  userId: string;
  sourceUrl: string;
  apiKeyEnc: string;
  kind?: "import" | "fix" | "retag" | "translate" | "embed" | "regenerate" | "browser" | "previews";
  /** browser import: seconds of the last rate-limit pause */
  backoff?: number;
}

export function parseImportQueueMessage(input: unknown): ImportQueueMessage {
  const msg = input as Partial<ImportQueueMessage>;
  if (!msg || typeof msg !== "object") throw new Error("INVALID_IMPORT_MESSAGE");
  if (typeof msg.jobId !== "string" || typeof msg.userId !== "string" ||
      typeof msg.sourceUrl !== "string" || typeof msg.apiKeyEnc !== "string") {
    throw new Error("INVALID_IMPORT_MESSAGE");
  }
  return msg as ImportQueueMessage;
}

export async function handleImportBatch(
  db: D1Database,
  batch: MessageBatch<unknown>,
  env: Env,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<void> {
  for (const message of batch.messages) {
    let msg: ImportQueueMessage;
    try {
      msg = parseImportQueueMessage(message.body);
    } catch {
      // 无法解析的消息：ack 避免死循环
      message.ack();
      continue;
    }

    // 任务不存在或已终态 → ack
    const job = await db
      .prepare("SELECT status FROM import_jobs WHERE id = ? AND user_id = ?")
      .bind(msg.jobId, msg.userId)
      .first<{ status: string }>();
    if (!job || job.status === "success" || job.status === "failed") {
      message.ack();
      continue;
    }

    try {
      if (msg.kind === "fix") {
        const apiKey = await decryptSecret(msg.apiKeyEnc, env.LLM_CONFIG_KEY);
        await runFixJob(db, msg.jobId, msg.userId, msg.sourceUrl, apiKey, env, opts);
      } else if (msg.kind === "retag") {
        // 维护任务：不依赖源实例，无需解密 api_key_enc
        await runRetagJob(db, msg.jobId, msg.userId);
      } else if (msg.kind === "embed") {
        // 维护任务：构建/刷新语义搜索索引；每次最多处理一批，剩余部分重新入队续跑
        await runEmbedJob(env, db, { ...msg, kind: "embed" });
      } else if (msg.kind === "browser") {
        // 浏览器书签导入：每次处理几条，按节奏重新入队续跑；模型限流时暂停
        await runBrowserImportJob(env, db, { ...msg, kind: "browser" }, opts);
      } else if (msg.kind === "previews") {
        // 维护任务：重新抓取网页预览图（缩略图）及缺失的简介/图标；每次最多处理一批，剩余部分重新入队续跑
        await runRefreshPreviewsJob(env, db, { ...msg, kind: "previews" }, opts);
      } else if (msg.kind === "regenerate") {
        // 维护任务：用当前对话模型重新生成 AI 标签；每次最多处理一批，剩余部分重新入队续跑
        await runRegenerateTagsJob(env, db, { ...msg, kind: "regenerate" }, opts);
      } else if (msg.kind === "translate") {
        // 维护任务：仅翻译标签，无需源 API key
        await runTranslateJob(db, msg.jobId, msg.userId, env, opts);
      } else {
        const apiKey = await decryptSecret(msg.apiKeyEnc, env.LLM_CONFIG_KEY);
        await runImportJob(db, msg.jobId, msg.userId, msg.sourceUrl, apiKey, opts);
      }
      message.ack();
    } catch (err) {
      // 自动重试：attempts 1-3 延迟重试；attempt 4 置 failed（断点保留）
      if (message.attempts <= 3) {
        const delaySeconds = RETRY_DELAYS[message.attempts - 1]!;
        const msgText = storeMessage(err, "server.import.failed");
        await db
          .prepare("UPDATE import_jobs SET error = ?, updated_at = ? WHERE id = ?")
          .bind(msgText, Date.now(), msg.jobId)
          .run();
        message.retry({ delaySeconds });
      } else {
        const msgText = storeMessage(err, "server.import.failed");
        await db
          .prepare("UPDATE import_jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
          .bind(msgText, Date.now(), msg.jobId)
          .run();
        message.ack();
      }
    }
  }
}
