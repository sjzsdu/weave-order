import { Inject, Injectable } from "@nestjs/common";
import type { MiningLead, MiningSearchPage } from "@weave-order/schema";
import type { Kernel } from "../kernel";
import { createOpportunitySearchProvider } from "../kernel/http-opportunity-search.provider";
import type { OpportunityMiningDeps } from "../kernel/opportunity-mining";
import { loadEnv } from "../platform/env";
import { createResilientLlmProvider } from "../platform/llm";
import { rethrowHttp } from "./controllers";
import { HumanActorService } from "./human-actor.service";
import { KERNEL } from "./tokens";

/**
 * 商机挖掘（s-020 闭环第二环）的 HTTP 组合根。
 *
 * - 同步段（`POST /api/opportunities/mining`）：入队 + 并发闸 + 无配置拒绝，
 *   响应里就是入队后的任务状态。
 * - 异步段：管道在 `runDetached` 重开的租户会话里执行——管道要跑几分钟，
 *   不能占着请求的 RLS 连接；失败不冒泡，结果全在 mining 状态行里。
 * - 搜索渠道与 LLM 句柄在这里组装，内核只认接口，换渠道不动管道逻辑。
 */
@Injectable()
export class OpportunityMiningService {
  constructor(
    @Inject(KERNEL) private readonly fallbackKernel: Kernel,
    @Inject(HumanActorService) private readonly human: HumanActorService,
  ) {}

  /** 入队并返回任务状态；管道随后在请求外执行。 */
  async start(authorization: string | undefined) {
    const status = await this.human.run(
      authorization,
      this.fallbackKernel,
      async (kernel, ctx) => {
        try {
          return await kernel.opportunities.startMining(ctx);
        } catch (error) {
          rethrowHttp(error);
        }
      },
      { scope: "write" },
    );
    // 入队成功才触发管道。runDetached 内部会 await 管道，但这里**不能 await 它**：
    // 否则 POST 会一直挂到搜索/抽取/落库结束（最长 5 分钟），前端拿不到 active=true。
    // 与审计导出一致用 `void` 触发；runDetached 自己开租户会话并吞异常，
    // 所以 fn 内部再兜一层：进 executor 前失败（模型配置解析等）也要结算 error。
    void this.human.runDetached(authorization, this.fallbackKernel, async (kernel) => {
      try {
        await kernel.opportunities.executeMining(this.buildDeps(kernel));
      } catch (error) {
        try {
          await kernel.opportunities.settleMiningFailure(error);
        } catch {
          // 连结算都失败只能等 6 分钟陈旧自愈；管道异常本身不冒泡到已结束的请求。
        }
      }
    });
    return status;
  }

  /**
   * 组装管道依赖。
   *
   * - 搜索渠道：由环境变量配置 HTTP 搜索网关；未配置时保留显式报错，不返回假结果。
   * - 线索抽取：与报价 agent 同一套 resilient provider——网关故障会被
   *   本地规则实现显式拒绝，管道据此结算 error，绝不伪装成「没挖到」。
   */
  protected buildDeps(kernel: Kernel): OpportunityMiningDeps {
    const env = loadEnv();
    return {
      search: createOpportunitySearchProvider(env),
      extract: async (input: {
        keyword: string;
        pages: MiningSearchPage[];
      }): Promise<MiningLead[]> => {
        const { settings, apiKey } = await kernel.llmSettings.resolveForProvider();
        const provider =
          env.LLM_PROVIDER === "openai-compatible" && settings.allowExternal
            ? "openai-compatible"
            : "local-rule";
        const llm = createResilientLlmProvider(provider, {
          settings,
          usage: kernel.usage,
          env,
          apiKey,
        });
        return llm.extractOpportunityLeads(input);
      },
    };
  }
}
