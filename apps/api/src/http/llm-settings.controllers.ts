import { Body, Controller, Get, Headers, Inject, Post, Put } from "@nestjs/common";
import type { TenantLlmSettingsResponse } from "@weave-order/schema";
import type { Kernel } from "../kernel";
import { requireHumanWithCapability } from "../kernel/capability-gate";
import { loadEnv } from "../platform/env";
import { testLlmGateway } from "../platform/llm";
import { rethrowHttp } from "./controllers";
import type { HumanActorService } from "./human-actor.service";
import { HUMAN_ACTOR, KERNEL } from "./tokens";

/**
 * 租户「小织模型」设置 HTTP 面。
 *
 * 产品结论：模型配置可以按租户覆盖平台默认值（含自带 Key），因此这里给租户
 * 一个自助页；但**密钥只写不读**——响应里只有末 4 位，任何接口都不返回明文。
 *
 * 读：`settings.edit` 之外的角色也能看（不含任何密钥，只是「现在用哪个模型」）。
 * 写 / 连通性测试：必须是 OWNER / MANAGER（`settings.edit`）。
 */
@Controller("api/settings/llm")
export class LlmSettingsController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
  ) {}

  @Get()
  async get(@Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel) => ({ ok: true, data: await this.snapshot(kernel) }),
        { scope: "read" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  /** 部分覆盖：只传要改的字段；`apiKey: null` 表示删掉自带 Key、回退平台 Key。 */
  @Put()
  async update(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => {
          await kernel.llmSettings.upsertTenant(body, ctx);
          return { ok: true, data: await this.snapshot(kernel) };
        },
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  /**
   * 连通性测试：只用**已保存**的地址与 Key 发 `GET /models`。
   *
   * 不接受前端传地址，从根上避开「把服务端当代理去打内网」的 SSRF 面。
   */
  @Post("test")
  async test(@Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async (kernel, ctx) => {
          requireHumanWithCapability(ctx, "settings.edit", "当前角色不能测试公司模型配置");
          const env = loadEnv();
          const { settings, apiKey } = await kernel.llmSettings.resolveForProvider();
          const baseUrl = settings.baseUrl || env.LLM_BASE_URL || "";
          const key = apiKey ?? env.LLM_API_KEY ?? "";
          if (!baseUrl) {
            return {
              ok: true,
              data: { ok: false, status: null, latencyMs: 0, message: "还没有配置网关地址" },
            };
          }
          if (!key.trim()) {
            return {
              ok: true,
              data: { ok: false, status: null, latencyMs: 0, message: "还没有可用的模型 Key" },
            };
          }
          return {
            ok: true,
            data: await testLlmGateway({ baseUrl, apiKey: key, timeoutMs: env.LLM_TIMEOUT_MS }),
          };
        },
        { scope: "write" },
      );
    } catch (error) {
      rethrowHttp(error);
    }
  }

  /** 组装「生效配置 + Key 来源 + 本月按模型用量」；调用方负责释放租户会话。 */
  private async snapshot(kernel: Kernel): Promise<TenantLlmSettingsResponse> {
    try {
      return await this.buildSnapshot(kernel);
    } catch (error) {
      rethrowHttp(error);
    }
  }

  private async buildSnapshot(kernel: Kernel): Promise<TenantLlmSettingsResponse> {
    const resolved = await kernel.llmSettings.resolve();
    const rows = await kernel.llmSettings.list();
    const byModel = await kernel.usage.monthlyByModel();
    const tenantKey = resolved.sources.apiKey === "TENANT";
    return {
      resolved,
      hasTenantOverride: rows.some((row) => row.scope === "TENANT"),
      apiKey: { source: tenantKey ? "TENANT" : "ENV", hint: resolved.apiKeyHint },
      usage: {
        period: new Date().toISOString().slice(0, 7),
        totalPromptTokens: byModel.reduce((sum, row) => sum + row.promptTokens, 0),
        totalCompletionTokens: byModel.reduce((sum, row) => sum + row.completionTokens, 0),
        byModel,
      },
    };
  }
}
