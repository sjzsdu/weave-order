import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Sse,
} from "@nestjs/common";
import type { MessageEvent } from "@nestjs/common";
import { AgentSessionAttachmentList, EntityId } from "@weave-order/schema";
import type { AgentSessionDetail } from "@weave-order/schema";
import type { Observable } from "rxjs";
import { Observable as RxObservable } from "rxjs";
import type { JsonValue } from "@weave-order/schema";
import type { Kernel } from "../kernel";
import { ToolRegistry } from "../tools/registry";
import { rethrowHttp } from "./controllers";
import type { HumanActorService } from "./human-actor.service";
import { IntentExecutorService } from "./intent-executor.service";
import { AgentTurnExecutorService } from "./agent-turn-executor.service";
import type { MediaService } from "../media/media.service";
import { HUMAN_ACTOR, KERNEL, MEDIA_SERVICE } from "./tokens";

/** 会话流按 5 秒增量拉取一次；首帧推完整快照，之后只推变化的行。 */
const STREAM_INTERVAL_MS = 5_000;

/**
 * 行版本签名：只比较会影响展示的字段，避免把整行 JSON 当指纹。
 *
 * 消息没有 `updatedAt`，保留期清空正文时用长度变化识别；工具调用与
 * 确认卡的状态迁移都带 `updatedAt`，可直接作为版本。
 */
function collectChanges<T extends { id: string }>(
  rows: T[],
  seen: Map<string, string>,
  eventType: string,
  versionOf: (row: T) => string,
): MessageEvent[] {
  const events: MessageEvent[] = [];
  for (const row of rows) {
    const version = versionOf(row);
    if (seen.get(row.id) === version) continue;
    seen.set(row.id, version);
    events.push({ type: eventType, data: row });
  }
  return events;
}

export interface AgentStreamCursor {
  session: string | null;
  messages: Map<string, string>;
  toolCalls: Map<string, string>;
  confirmations: Map<string, string>;
  intents: Map<string, string>;
}

export function createAgentStreamCursor(): AgentStreamCursor {
  return {
    session: null,
    messages: new Map(),
    toolCalls: new Map(),
    confirmations: new Map(),
    intents: new Map(),
  };
}

/** 以首帧快照为基线，之后只产出「新增或状态变化」的逐事件推送。 */
export function diffSessionDetail(
  detail: AgentSessionDetail,
  seen: AgentStreamCursor,
): MessageEvent[] {
  const events: MessageEvent[] = [];

  const sessionVersion = detail.session.updatedAt;
  if (seen.session !== sessionVersion) {
    seen.session = sessionVersion;
    events.push({ type: "session", data: detail.session });
  }

  events.push(
    ...collectChanges(detail.intents, seen.intents, "intent", (intent) => intent.updatedAt),
  );
  events.push(
    ...collectChanges(
      detail.messages,
      seen.messages,
      "message",
      (message) => `${message.status}|${message.content.length}|${message.attachmentIds.length}`,
    ),
  );
  events.push(
    ...collectChanges(detail.toolCalls, seen.toolCalls, "toolCall", (call) => call.updatedAt),
  );
  events.push(
    ...collectChanges(
      detail.confirmations,
      seen.confirmations,
      "confirmation",
      (card) => `${card.updatedAt}|${card.assigneeId}`,
    ),
  );

  return events;
}

function parseId(raw: string, field: string): string {
  const parsed = EntityId.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException(`${field} 必须是 UUID`);
  }
  return parsed.data;
}

/**
 * 智能体会话 HTTP 面（C-004）。
 *
 * 控制器只做路由与参数校验；会话归属、归档只读、确认卡状态机、
 * 能力与数据范围判定全部在内核里。任何失败都按契约表映射状态码。
 */
@Controller("api")
export class AgentSessionController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
    @Inject(IntentExecutorService) private readonly executor: IntentExecutorService,
    @Inject(AgentTurnExecutorService) private readonly turns: AgentTurnExecutorService,
    @Inject(MEDIA_SERVICE) private readonly media: MediaService,
  ) {}

  @Get("agent/confirmations")
  async confirmations(@Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentConfirmations.listForAssignee(ctx),
        { scope: "read" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Post("agent/sessions")
  async create(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentSessions.create(body, ctx),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  /** 当前成员可用的工具目录；模型与前端都从这里取，不各存一份。 */
  @Get("agent/tools")
  async tools(@Query("q") keyword?: string, @Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        (_kernel, ctx) => {
          if (ctx.actor.type !== "HUMAN" || !ctx.actor.role) {
            throw new BadRequestException("工具目录只对成员开放");
          }
          const registry = new ToolRegistry({ role: ctx.actor.role });
          return Promise.resolve({
            tools: keyword ? registry.search(keyword) : registry.list(),
          });
        },
        { scope: "read" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Get("agent/sessions")
  async list(@Query() query: unknown, @Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentSessions.list(query, ctx),
        { scope: "read" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Get("agent/sessions/:id")
  async detail(@Param("id") rawId: string, @Headers("authorization") authorization?: string) {
    const sessionId = parseId(rawId, "sessionId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentSessions.get(sessionId, ctx),
        { scope: "read" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Patch("agent/sessions/:id")
  async update(
    @Param("id") rawId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    const sessionId = parseId(rawId, "sessionId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentSessions.update(sessionId, body, ctx),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Get("agent/sessions/:id/attachments")
  async listAttachments(
    @Param("id") rawId: string,
    @Headers("authorization") authorization?: string,
  ) {
    const sessionId = parseId(rawId, "sessionId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => {
          const rows = await kernel.agentSessions.listAttachmentKeys(sessionId, ctx);
          const attachments = await Promise.all(
            rows
              .filter((row): row is typeof row & { objectKey: string } => Boolean(row.objectKey))
              .map(async (row) => ({
                id: row.id,
                mimeType: row.mimeType ?? "application/octet-stream",
                url: await this.media.imageUrl(row.objectKey),
              })),
          );
          return AgentSessionAttachmentList.parse({ attachments });
        },
        { scope: "read" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Post("agent/sessions/:id/attachments")
  @HttpCode(201)
  async registerAttachments(
    @Param("id") rawId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    const sessionId = parseId(rawId, "sessionId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentSessions.registerAttachments(sessionId, body, ctx),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Post("agent/sessions/:id/messages")
  @HttpCode(202)
  async sendMessage(
    @Param("id") rawId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    const sessionId = parseId(rawId, "sessionId");
    try {
      const { result, turn, execution } = await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => {
          // 有真实模型时走工具调度：模型自己选工具，动作仍由工具运行时校验。
          const turnEnabled = await this.turns.enabledFor(kernel);
          const result = await kernel.agentSessions.sendMessage(sessionId, body, ctx, {
            createIntent: !turnEnabled,
          });
          if (turnEnabled) {
            return {
              result,
              turn: {
                messageId: result.round.messageId,
                text: result.message.content,
                attachmentIds: result.message.attachmentIds,
              },
              execution: null,
            };
          }
          if (!result.round.intentId) return { result, turn: null, execution: null };
          const intent = await kernel.intent.get(result.round.intentId);
          // 同一 clientRequestId 重放时意图已在执行或已完成，不能再起一轮。
          if (intent.status !== "QUEUED") return { result, turn: null, execution: null };
          await kernel.intent.markRunning(intent.id);
          const detail = await kernel.agentSessions.get(sessionId, ctx);
          return {
            result,
            turn: null,
            execution: {
              intentId: intent.id,
              text: result.message.content,
              ...(detail.session.context
                ? { context: detail.session.context as unknown as JsonValue }
                : {}),
            },
          };
        },
        { scope: "write" },
      );
      if (turn) {
        this.turns.start(authorization, { ...turn, sessionId });
      } else if (execution) {
        this.executor.start(authorization, { ...execution, sessionId });
      }
      return result;
    } catch (error) {
      rethrowHttp(error);
    }
  }

  /**
   * 会话流（C-004 契约表）：首帧推完整快照，之后逐事件推消息、工具调用、
   * 确认卡与意图的增量变化。
   *
   * 不在这里缓存业务状态：每次增量仍走内核的本人校验与数据范围，
   * 避免「流里看得见、详情接口看不见」的两套口径。增量按 id + 版本字段
   * 判重，断线重连会重新拿到快照，不依赖服务端保留游标。
   */
  @Sse("agent/sessions/:id/stream")
  stream(
    @Param("id") rawId: string,
    @Headers("authorization") authorization?: string,
  ): Observable<MessageEvent> {
    const sessionId = parseId(rawId, "sessionId");
    return new RxObservable<MessageEvent>((subscriber) => {
      let stopped = false;
      let initialized = false;
      const seen = createAgentStreamCursor();

      const push = async () => {
        if (stopped) return;
        try {
          const detail = await this.human.run(
            authorization,
            this.kernel,
            async (kernel, ctx) => kernel.agentSessions.get(sessionId, ctx),
            { scope: "read" },
          );
          if (stopped) return;
          if (!initialized) {
            initialized = true;
            subscriber.next({ type: "snapshot", data: detail });
            // 首帧全部记为已见，后续只推变化，避免快照后立刻重复一份全量。
            diffSessionDetail(detail, seen);
            return;
          }
          for (const event of diffSessionDetail(detail, seen)) {
            subscriber.next(event);
          }
        } catch (error) {
          if (!stopped) {
            subscriber.next({
              type: "error",
              data: { message: error instanceof Error ? error.message : "读取会话失败" },
            });
          }
        }
      };
      void push();
      const timer = setInterval(() => void push(), STREAM_INTERVAL_MS);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    });
  }

  /** 租户级会话保留天数（09-agents §8）。 */
  @Get("settings/agent-session")
  async getSessionSettings(@Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(authorization, this.kernel, async (kernel, ctx) => ({
        ok: true,
        data: await kernel.agentSessions.getSettings(ctx),
      }));
    } catch (error) {
      rethrowHttp(error);
    }
  }

  /** 保存会话保留天数；无 `settings.edit` 的角色在这里得到 403，且内核零写入。 */
  @Patch("settings/agent-session")
  async updateSessionSettings(
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    try {
      return await this.human.run(authorization, this.kernel, async (kernel, ctx) => ({
        ok: true,
        data: await kernel.agentSessions.updateSettings(body ?? {}, ctx),
      }));
    } catch (error) {
      rethrowHttp(error);
    }
  }
}

/**
 * 确认卡 HTTP 面（C-004 §3.4）。
 *
 * 批准 / 拒绝 / 转交都是状态迁移；批准后的业务执行由内核回到原契约，
 * 失败时卡片仍保留 APPROVED，工具调用标记 FAILED。
 */
@Controller("api")
export class AgentConfirmationController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
  ) {}

  @Post("agent/confirmations/:id/approve")
  @HttpCode(200)
  async approve(
    @Param("id") rawId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    const confirmationId = parseId(rawId, "confirmationId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentConfirmations.approve(confirmationId, body, ctx),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Post("agent/confirmations/:id/reject")
  @HttpCode(200)
  async reject(
    @Param("id") rawId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    const confirmationId = parseId(rawId, "confirmationId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentConfirmations.reject(confirmationId, body, ctx),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Post("agent/confirmations/:id/cancel")
  @HttpCode(200)
  async cancel(
    @Param("id") rawId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    const confirmationId = parseId(rawId, "confirmationId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentConfirmations.cancel(confirmationId, body, ctx),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  @Post("agent/confirmations/:id/transfer")
  @HttpCode(200)
  async transfer(
    @Param("id") rawId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    const confirmationId = parseId(rawId, "confirmationId");
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => kernel.agentConfirmations.transfer(confirmationId, body, ctx),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }
}
