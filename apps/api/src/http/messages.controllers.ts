import { Controller, Headers, HttpCode, HttpStatus, Inject, Param, Post } from "@nestjs/common";
import { EntityId, MessageHandledResult } from "@weave-order/schema";
import type { Kernel } from "../kernel";
import { rethrowHttp } from "./controllers";
import type { HumanActorService } from "./human-actor.service";
import { HUMAN_ACTOR, KERNEL } from "./tokens";

/**
 * 业务员收件箱的写通道（C-001 v7「小织收件箱」）。
 *
 * 只有「标记已处理」一个动作：收件箱是读模型，没有独立的表或屏幕，
 * 读侧由 `shareDelivery.listInbox` 提供；本控制器只加这一条写路径。
 *
 * 权限（`quote.write`）与「仅收件人本人可标」都在 kernel 判定，
 * 控制器只负责把路径参数校验成 UUID、把内核错误映射成 HTTP 状态码：
 * 不存在 → 404、非本人或无权 → 403、非法 UUID → 400。
 */
@Controller("api")
export class MessageController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
  ) {}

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
