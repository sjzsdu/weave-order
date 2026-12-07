import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { EntityId, InboxMessageList, MessageHandledResult } from "@weave-order/schema";
import type { Kernel } from "../kernel";
import { rethrowHttp } from "./controllers";
import type { HumanActorService } from "./human-actor.service";
import { HUMAN_ACTOR, KERNEL } from "./tokens";

/** 收件箱单页上限：与内核默认值同量级，也挡住 `?limit=100000` 这类拖库请求。 */
const INBOX_MAX_LIMIT = 100;
const INBOX_DEFAULT_LIMIT = 50;

/**
 * `?limit=` 的校验。
 *
 * 非法值直接 400 而不是静默回退默认值：前端传错时应该当场看见，而不是
 * 「明明请求了 200 条却只回来 50 条」这种没人能解释的现象。
 */
export function parseInboxLimit(raw: string | string[] | undefined): number {
  if (raw === undefined || raw === "") return INBOX_DEFAULT_LIMIT;
  if (Array.isArray(raw)) {
    throw new BadRequestException("limit 只能出现一次");
  }
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    throw new BadRequestException(`limit 必须是正整数，收到 ${raw}`);
  }
  const value = Number(text);
  if (value < 1 || value > INBOX_MAX_LIMIT) {
    throw new BadRequestException(`limit 必须在 1–${INBOX_MAX_LIMIT} 之间`);
  }
  return value;
}

/**
 * 业务员收件箱（C-001 v7「小织收件箱」）。
 *
 * 读：`GET /api/messages/inbox` 返回当前 actor 自己的未处理留言，与内核
 * `shareDelivery.listInbox` 同一条 JOIN 口径（`DELIVERED` 过滤、按事实时间倒序）。
 * 写：`POST /api/messages/:eventId/handle` 只有一个动作「标记已处理」。
 *
 * 权限（`quote.write`）与「仅收件人本人可标」都在 kernel 判定，控制器只负责
 * 把路径参数校验成 UUID / 把 limit 校验成整数、把内核错误映射成 HTTP 状态码：
 * 不存在 → 404、非本人或无权 → 403、非法入参 → 400。
 */
@Controller("api")
export class MessageController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
  ) {}

  /** 未处理留言列表：只含当前 actor 自己的行，非收件人不会看到别人的留言。 */
  @Get("messages/inbox")
  async inbox(
    @Query("limit") rawLimit?: string | string[],
    @Headers("authorization") authorization?: string,
  ) {
    const limit = parseInboxLimit(rawLimit);
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) =>
          InboxMessageList.parse({
            messages: await kernel.shareDelivery.listInboxMessages(ctx, limit),
          }),
        { scope: "read" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  /** 标记已处理：幂等，重复标记返回首次 `handledAt`。 */
  @Post("messages/:eventId/handle")
  @HttpCode(HttpStatus.OK)
  async handle(
    @Param("eventId") eventId: string,
    @Headers("authorization") authorization?: string,
  ) {
    try {
      const id = EntityId.parse(eventId);
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) =>
          MessageHandledResult.parse({
            ok: true,
            data: await kernel.shareDelivery.markHandled(id, ctx),
          }),
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }
}
