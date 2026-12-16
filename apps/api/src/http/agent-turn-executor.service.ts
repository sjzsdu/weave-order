import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Kernel } from "../kernel";
import { loadEnv } from "../platform/env";
import { createResilientLlmProvider } from "../platform/llm";
import type { KernelContext } from "../kernel/audit";
import type { MediaService } from "../media/media.service";
import { HumanActorService } from "./human-actor.service";
import { HUMAN_ACTOR, KERNEL, MEDIA_SERVICE } from "./tokens";

export interface AgentTurnExecutionInput {
  sessionId: string;
  messageId: string;
  text: string;
  attachmentIds: string[];
}

/**
 * 会话工具调度执行器（C-004）。
 *
 * 只有配置了真实企业模型网关时才启用；否则继续走旧意图通道，避免把
 * 「模型未配置」伪装成「小织能选工具」。HTTP 已经返回 202，结果异步写回会话。
 */
@Injectable()
export class AgentTurnExecutorService {
  private readonly logger = new Logger(AgentTurnExecutorService.name);

  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
    @Inject(MEDIA_SERVICE) private readonly media: MediaService,
  ) {}

  /** 当前租户是否有可用于工具调度的真实模型。 */
  async enabled(): Promise<boolean> {
    return this.enabledFor(this.kernel);
  }

  /** 按请求内核判定；租户覆盖 LLM 设置时以该租户为准。 */
  async enabledFor(kernel: Kernel): Promise<boolean> {
    const env = loadEnv();
    if (env.LLM_PROVIDER !== "openai-compatible") return false;
    const settings = await kernel.llmSettings.resolve();
    return settings.allowExternal;
  }

  start(authorization: string | undefined, input: AgentTurnExecutionInput): void {
    void this.run(authorization, input).catch((error) => {
      this.logger.error(
        `会话回合执行失败 sessionId=${input.sessionId} messageId=${input.messageId}`,
        error instanceof Error ? error.stack : String(error),
      );
    });
  }

  async run(authorization: string | undefined, input: AgentTurnExecutionInput): Promise<void> {
    const env = loadEnv();
    await this.human.run(
      authorization,
      this.kernel,
      async (kernel, ctx) => {
        const { settings, apiKey } = await kernel.llmSettings.resolveForProvider();
        const llm = createResilientLlmProvider("openai-compatible", {
          settings,
          usage: kernel.usage,
          env,
          apiKey,
        });
        const attachments = await this.resolveAttachments(
          kernel,
          ctx,
          input.sessionId,
          input.attachmentIds,
        );
        await kernel.agentTurns.run({
          sessionId: input.sessionId,
          messageId: input.messageId,
          text: input.text,
          ...(attachments.length > 0 ? { attachments } : {}),
          ctx,
          llm,
        });
      },
      { scope: "write" },
    );
  }

  /** 只取本轮消息引用的图片，避免每轮重复上传历史附件。 */
  private async resolveAttachments(
    kernel: Kernel,
    ctx: KernelContext,
    sessionId: string,
    attachmentIds: string[],
  ): Promise<{ url: string; mimeType: string }[]> {
    if (attachmentIds.length === 0) return [];
    const wanted = new Set(attachmentIds);
    const rows = (await kernel.agentSessions.listAttachmentKeys(sessionId, ctx)).filter(
      (row): row is typeof row & { objectKey: string } =>
        wanted.has(row.id) && Boolean(row.objectKey),
    );
    return Promise.all(
      rows.map(async (row) => ({
        url: await this.media.imageUrl(row.objectKey),
        mimeType: row.mimeType ?? "application/octet-stream",
      })),
    );
  }
}
