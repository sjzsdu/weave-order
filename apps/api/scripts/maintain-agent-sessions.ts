/**
 * 小织会话保留期清理（C-004）。
 *
 * 到期后清空消息正文与附件引用，保留工具调用与确认卡的审计摘要；
 * 会话本身归档不删除。默认每批 200 个会话，支持 --dry-run 预览。
 *
 *   pnpm --filter @weave-order/api maintain:sessions -- --dry-run
 *   pnpm --filter @weave-order/api maintain:sessions
 */
import { connectDatabase } from "../src/platform/database";
import { loadEnv } from "../src/platform/env";

const BATCH = Math.max(1, Number(process.env.AGENT_RETENTION_BATCH ?? 200));
const DRY_RUN = process.argv.includes("--dry-run");

interface DueSession {
  id: string;
  tenant_id: string;
}

interface SessionStats {
  messages: string;
  attachments: string;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const handle = connectDatabase(env.DATABASE_URL);
  try {
    const due = await handle.pool.query<DueSession>(
      `SELECT id, tenant_id
         FROM agent_sessions
        WHERE retention_until IS NOT NULL
          AND retention_until <= now()
        ORDER BY retention_until
        LIMIT $1`,
      [BATCH],
    );

    let clearedSessions = 0;
    let clearedMessages = 0;
    let clearedAttachments = 0;

    for (const session of due.rows) {
      const stats = await handle.pool.query<SessionStats>(
        `SELECT count(*) FILTER (
                  WHERE content <> '' OR cardinality(attachment_ids) > 0
                )::text AS messages,
                COALESCE(sum(cardinality(attachment_ids)), 0)::text AS attachments
           FROM agent_messages
          WHERE tenant_id = $1 AND session_id = $2`,
        [session.tenant_id, session.id],
      );
      const messages = Number(stats.rows[0]?.messages ?? 0);
      const attachments = Number(stats.rows[0]?.attachments ?? 0);
      if (messages > 0) {
        clearedSessions += 1;
        clearedMessages += messages;
        clearedAttachments += attachments;
      }
      if (DRY_RUN) continue;
      await handle.pool.query(
        `UPDATE agent_messages
            SET content = '', attachment_ids = '{}'
          WHERE tenant_id = $1 AND session_id = $2`,
        [session.tenant_id, session.id],
      );
      await handle.pool.query(
        `UPDATE agent_sessions
            SET status = 'ARCHIVED', archived_at = now(), updated_at = now()
          WHERE tenant_id = $1 AND id = $2`,
        [session.tenant_id, session.id],
      );
    }

    console.log(
      `${DRY_RUN ? "（预览）" : "✔"} 会话保留期清理：扫描 ${due.rows.length} 个到期会话，` +
        `清空 ${clearedSessions} 个会话 / ${clearedMessages} 条消息 / ${clearedAttachments} 个附件引用`,
    );
  } finally {
    await handle.pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error("✖ 会话保留期清理失败：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
