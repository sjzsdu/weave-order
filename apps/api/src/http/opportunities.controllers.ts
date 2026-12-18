import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { OpportunityStatus } from "@weave-order/schema";
import type { Kernel } from "../kernel";
import { requireHumanWithCapability } from "../kernel/capability-gate";
import { rethrowHttp } from "./controllers";
import type { HumanActorService } from "./human-actor.service";
import type { OpportunityMiningService } from "./opportunity-mining.service";
import { HUMAN_ACTOR, KERNEL, OPPORTUNITY_MINING } from "./tokens";

/**
 * 商机页 HTTP 面（s-016 O 区，v1）。
 *
 * 控制器只做路由、参数解析与错误映射；状态判断在 `kernel.opportunities`。
 * 读路径显式要求 `opportunity.read`，写路径的服务层要求 `opportunity.convert`，
 * 两层都查同一张能力表，避免「前端藏了按钮、后端还能调」。
 */
@Controller("api")
export class OpportunityController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
    @Inject(OPPORTUNITY_MINING) private readonly mining: OpportunityMiningService,
  ) {}

  /** 列表 + 四页签计数（同源）。status 不传 = 全部。 */
  @Get("opportunities")
  async list(
    @Query("status") status: string | undefined,
    @Headers("authorization") authorization?: string,
  ) {
    const parsed = status === undefined ? undefined : OpportunityStatus.safeParse(status);
    if (parsed && !parsed.success) {
      throw new BadRequestException("status 只能是 open / converted / ignored");
    }
    const filter = parsed?.success ? parsed.data : undefined;
    return this.human.run(
      authorization,
      this.kernel,
      async (kernel, ctx) => {
        try {
          requireHumanWithCapability(ctx, "opportunity.read", "当前角色不能查看商机");
          return await kernel.opportunities.list(filter, ctx);
        } catch (error) {
          rethrowHttp(error);
        }
      },
      { scope: "read" },
    );
  }

  /** 挖掘任务状态读法（active / found / error）。 */
  @Get("opportunities/mining")
  async miningStatus(@Headers("authorization") authorization?: string) {
    return this.human.run(
      authorization,
      this.kernel,
      async (kernel, ctx) => {
        try {
          requireHumanWithCapability(ctx, "opportunity.read", "当前角色不能查看商机");
          return await kernel.opportunities.miningStatus(ctx);
        } catch (error) {
          rethrowHttp(error);
        }
      },
      { scope: "read" },
    );
  }

  /** 挖掘关键词配置读法；没配置过的租户返回空数组（= 未配置）。 */
  @Get("opportunities/mining/config")
  async miningConfig(@Headers("authorization") authorization?: string) {
    return this.human.run(
      authorization,
      this.kernel,
      async (kernel, ctx) => {
        try {
          requireHumanWithCapability(ctx, "opportunity.read", "当前角色不能查看商机");
          return await kernel.opportunities.miningConfig(ctx);
        } catch (error) {
          rethrowHttp(error);
        }
      },
      { scope: "read" },
    );
  }

  /**
   * 保存挖掘关键词配置（1-10 个）。
   *
   * 写路径要 `opportunity.convert`：配置决定了这个租户下一轮挖什么，
   * 与「转客户」是同一批有处分权的人。
   */
  @Put("opportunities/mining/config")
  @HttpCode(200)
  async saveMiningConfig(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.human.run(
      authorization,
      this.kernel,
      async (kernel, ctx) => {
        try {
          return await kernel.opportunities.saveMiningConfig(body, ctx);
        } catch (error) {
          rethrowHttp(error);
        }
      },
      { scope: "write" },
    );
  }

  /**
   * 触发挖掘任务（s-020）：同步入队（权限 / 无配置 / 并发闸都在内核收口），
   * 管道本体由 OpportunityMiningService 在请求外执行；无配置与运行中重复
   * 入队的错误带 `error.code`（MINING_NOT_CONFIGURED / MINING_ALREADY_ACTIVE）。
   */
  @Post("opportunities/mining")
  @HttpCode(200)
  async startMining(@Headers("authorization") authorization?: string) {
    return this.mining.start(authorization);
  }

  /** 忽略商机（前端已做二次确认）。 */
  @Post("opportunities/:id/ignore")
  @HttpCode(200)
  async ignore(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(
      authorization,
      this.kernel,
      async (kernel, ctx) => {
        try {
          return { opportunity: await kernel.opportunities.ignore(id, ctx) };
        } catch (error) {
          rethrowHttp(error);
        }
      },
      { scope: "write" },
    );
  }

  /** 转客户绑定：新建客户成功后把商机指向它。 */
  @Post("opportunities/:id/convert")
  @HttpCode(200)
  async convert(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(
      authorization,
      this.kernel,
      async (kernel, ctx) => {
        try {
          return { opportunity: await kernel.opportunities.convert(id, body, ctx) };
        } catch (error) {
          rethrowHttp(error);
        }
      },
      { scope: "write" },
    );
  }
}
