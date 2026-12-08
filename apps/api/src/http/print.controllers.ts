import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from "@nestjs/common";
import {
  CreateShipmentInput,
  PrintDocumentKind,
  ReprintReason,
  statusForFailureCode,
} from "@weave-order/schema";
import type {
  PrintCenterSnapshot,
  PrintJobBatchResult,
  PrintJobList,
  PrintLogEntry,
  PrintTemplateList,
  ShipmentView,
} from "@weave-order/schema";
import { isKernelError } from "../kernel";
import { requireHumanWithCapability } from "../kernel/capability-gate";
import type { Kernel } from "../kernel";
import { PrintError } from "../kernel/print";
import { PrintAgentAuthService } from "../kernel/print/agent-auth.service";
import type { AgentDb, AgentIdentity } from "../kernel/print/agent-auth.service";
import { PrintAgentHub } from "../kernel/print/agent-hub";
import { PrintDeviceService } from "../kernel/print/print-devices.service";
import { PrintJobService } from "../kernel/print/print-jobs.service";
import { PrintTemplateService } from "../kernel/print/print-templates.service";
import { PrintViewService } from "../kernel/print/print-view.service";
import { SampleCardService } from "../kernel/print/sample-card.service";
import { loadEnv } from "../platform/env";
import { HUMAN_ACTOR, KERNEL } from "./tokens";
import type { HumanActorService } from "./human-actor.service";

function rethrowPrint(error: unknown): never {
  if (error instanceof PrintError) {
    if (error.code === "PRINT_AGENT_UNAUTHORIZED") {
      throw new UnauthorizedException({ error: { code: error.code, message: error.message } });
    }
    throw new BadRequestException({ error: { code: error.code, message: error.message } });
  }
  if (isKernelError(error)) {
    // 状态码与工具层同源：内核拒绝按「冲突 409 / 业务拒绝 422」裁决，
    // 不再一律 400 —— 否则同一份契约在打印面与工具面给出不同答案。
    const status = statusForFailureCode(error.code, error.details.reason);
    const body =
      status === 403
        ? { error: { code: error.code, message: error.message } }
        : { error: { code: error.code, message: error.message, ...error.details } };
    throw new HttpException(body, status);
  }
  throw error;
}

/** 打印代理侧只需要 claim / report，但服务构造需要完整的组合根。 */
function printJobsFor(db: AgentDb, tenantId: string): PrintJobService {
  const env = loadEnv();
  const templates = new PrintTemplateService(db, tenantId);
  const sampleCards = new SampleCardService(
    db,
    tenantId,
    { shareSecret: env.QUOTE_SHARE_SECRET, publicAppUrl: env.PUBLIC_APP_URL },
    templates,
  );
  return new PrintJobService(
    db,
    tenantId,
    new PrintViewService(db, tenantId),
    templates,
    sampleCards,
  );
}

/**
 * 打印中心 HTTP 面（人工操作）。
 *
 * 所有写操作都经内核租户会话；打印中心只读业务表，写入自己的打印表。
 * 模板、任务、箱、扫码都留审计。
 */
@Controller("api")
export class PrintController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
    @Inject(PrintAgentHub) private readonly hub: PrintAgentHub,
  ) {}

  private attach(kernel: Kernel) {
    kernel.print.jobs.setDispatcher((input) => this.hub.dispatch(input));
    return kernel.print;
  }

  @Get("print/center")
  async center(@Headers("authorization") authorization?: string): Promise<PrintCenterSnapshot> {
    return this.human.run(authorization, this.kernel, async (kernel) =>
      this.attach(kernel).snapshot(),
    );
  }

  @Get("print/jobs")
  async jobs(
    @Query("status") status?: string,
    @Query("limit") limit?: string,
    @Headers("authorization") authorization?: string,
  ): Promise<PrintJobList> {
    return this.human.run(authorization, this.kernel, async (kernel) =>
      this.attach(kernel).jobs.list({
        ...(status ? { status } : {}),
        limit: Number(limit) || 50,
      }),
    );
  }

  @Post("print/jobs")
  async enqueue(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        const result = await this.attach(kernel).jobs.enqueue(body, ctx);
        return {
          job: result.job,
          deduplicated: result.deduplicated,
          message: result.deduplicated ? "已在队列：不会重复出纸" : "已入队：代理在线会自动打印",
        };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/preview")
  @HttpCode(200)
  async preview(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return {
          preview: await this.attach(kernel).sampleCards.preview(body, ctx.actor.id),
        };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Get("print/jobs/:id")
  async job(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      try {
        return { job: await this.attach(kernel).jobs.get(id) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** 一份报价的打印记录：抽取「补打」入口的数据。 */
  @Get("print/sample-cards/:quoteId")
  async sampleCardJobs(
    @Param("quoteId") quoteId: string,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      try {
        return { jobs: await this.attach(kernel).jobs.listForQuote(quoteId) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** 报价行清单：编辑器据此选「出哪一行的样卡」，不再写死第 0 行。 */
  @Get("print/sample-cards/:quoteId/lines")
  async sampleCardLines(
    @Param("quoteId") quoteId: string,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      try {
        return { lines: await this.attach(kernel).sampleCards.listLines(quoteId) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** 一键打全部样卡：报价每行一张，各自幂等。 */
  @Post("print/sample-cards/:quoteId")
  async printSampleCards(
    @Param("quoteId") quoteId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).jobs.printSampleCards(quoteId, body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** 补打：必须选原因；不新建样品。 */
  @Post("print/sample-cards/:quoteId/reprint")
  async reprintSampleCard(
    @Param("quoteId") quoteId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).jobs.reprintSampleCard(quoteId, body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** 独立样品标签：按样品出纸，不依赖报价。 */
  @Post("print/sample-labels/:sampleId/preview")
  @HttpCode(200)
  async previewSampleLabel(
    @Param("sampleId") sampleId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return {
          preview: await this.attach(kernel).jobs.previewSampleLabel(sampleId, body, ctx.actor.id),
        };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/sample-labels/:sampleId")
  async printSampleLabel(
    @Param("sampleId") sampleId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).jobs.printSampleLabel(sampleId, body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Get("print/sample-labels/:sampleId")
  async sampleLabelJobs(
    @Param("sampleId") sampleId: string,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      try {
        return { jobs: await this.attach(kernel).jobs.listForSample(sampleId) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/sample-labels/:sampleId/reprint")
  async reprintSampleLabel(
    @Param("sampleId") sampleId: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).jobs.reprintSampleLabel(sampleId, body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/jobs/bundle")
  async bundle(
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ): Promise<PrintJobBatchResult> {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).jobs.enqueueBundle(body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/jobs/:id/cancel")
  async cancel(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return { job: await this.attach(kernel).jobs.cancel(id, ctx) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/jobs/:id/retry")
  async retry(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return { job: await this.attach(kernel).jobs.retry(id, ctx) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Get("print/logs")
  async logs(
    @Query("limit") limit?: string,
    @Headers("authorization") authorization?: string,
  ): Promise<{ logs: PrintLogEntry[] }> {
    return this.human.run(authorization, this.kernel, async (kernel) => ({
      logs: await this.attach(kernel).jobs.logs(Number(limit) || 50),
    }));
  }

  @Get("print/templates")
  async templates(
    @Query("kind") kind?: string,
    @Headers("authorization") authorization?: string,
  ): Promise<PrintTemplateList> {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      const parsed = kind ? PrintDocumentKind.safeParse(kind) : null;
      if (kind && !parsed?.success) throw new BadRequestException("未知单据类型");
      return {
        templates: await this.attach(kernel).templates.list(
          parsed?.success ? parsed.data : undefined,
        ),
      };
    });
  }

  @Post("print/templates")
  async publishTemplate(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return { template: await this.attach(kernel).templates.publish(body, ctx) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** P0c：复制系统模板为自己的草稿，正式打印在发布前不受影响。 */
  @Post("print/templates/copy")
  async copyTemplate(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).templates.copyFromSystem(body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** P0c：模板详情（已发布版本 + 草稿），编辑器打开时调用。 */
  @Get("print/templates/:id")
  async templateDetail(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      try {
        return await this.attach(kernel).templates.detail(id);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** P0c：保存草稿。只写草稿行，不改任何已发布版本。 */
  @Put("print/templates/:id/draft")
  async saveDraft(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).templates.saveDraft(id, body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** P0c：回滚到历史版本。版本行不动，只切 activeVersionId。 */
  @Post("print/templates/:id/versions/:versionId/activate")
  async activateVersion(
    @Param("id") id: string,
    @Param("versionId") versionId: string,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).templates.activateVersion(id, versionId, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /**
   * 只读静态预览：系统模板（scope=SYSTEM）与租户模板的「查看版式」。
   * HTML 返回模板正文（前端进沙箱 iframe，禁脚本）；ZPL/TSPL 返回图元 + 指令文本。
   * 不加载草稿、不写库，任何能登录的租户成员都能看。
   */
  @Get("print/templates/:id/static-preview")
  async staticPreviewTemplate(
    @Param("id") id: string,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      try {
        return await this.attach(kernel).templates.staticPreview(id);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** P0c：用真实报价数据预览编辑器里的模板（草稿优先），不入队。 */
  @Post("print/templates/:id/preview")
  @HttpCode(200)
  async previewTemplate(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        const print = this.attach(kernel);
        const resolved = await print.templates.resolveForEdit(id);
        return {
          preview: await print.sampleCards.preview(body, ctx.actor.id, resolved),
        };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /** P0c：试打一张。真的出纸，但不进正式打印记录。 */
  @Post("print/templates/:id/test-print")
  async testPrintTemplate(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).jobs.testPrintSampleCard(id, body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  /**
   * 已发布版本是只读的：要改只能发新版本。
   * 显式挡住 PUT/PATCH，避免客户端以为「改一下就行」而悄悄覆盖已出纸的版式。
   */
  @Put("print/templates/:id/versions/:versionId")
  @Patch("print/templates/:id/versions/:versionId")
  updateVersion(): never {
    throw new BadRequestException({
      error: {
        code: "PRINT_TEMPLATE_VERSION_IMMUTABLE",
        message: "已发布的模板版本不可修改：请发布新版本",
      },
    });
  }

  @Post("print/templates/:id/versions")
  async publishVersion(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        const input = { ...(body as Record<string, unknown>), templateId: id };
        return { template: await this.attach(kernel).templates.publishVersion(input, ctx) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Get("print/devices")
  async devices(@Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel) =>
      this.attach(kernel).devices.list(),
    );
  }

  @Post("print/devices/agents")
  async registerAgent(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        return await this.attach(kernel).devices.register(body, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/devices/agents/:id/disable")
  async disableAgent(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        await this.attach(kernel).devices.disable(id, ctx);
        return { ok: true };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Get("shipping/pending")
  async pending(@Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel) => ({
      orders: await this.attach(kernel).views.listPendingShipping(20),
    }));
  }

  @Post("orders/:id/shipments")
  async createShipment(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        requireHumanWithCapability(ctx, "shipment.write", "当前角色不能创建发货单");
        const input = { ...(body as Record<string, unknown>), orderId: id };
        const shipment = await kernel.orderShipments.create(CreateShipmentInput.parse(input), ctx);
        return { shipment, view: await this.attach(kernel).views.getShipmentView(shipment.id) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Get("orders/:id/shipments")
  async listShipments(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel) => ({
      shipments: await kernel.orderShipments.listByOrder(id),
    }));
  }

  @Get("shipments/:id")
  async shipment(
    @Param("id") id: string,
    @Headers("authorization") authorization?: string,
  ): Promise<ShipmentView> {
    return this.human.run(authorization, this.kernel, async (kernel) => {
      try {
        return await this.attach(kernel).views.getShipmentView(id);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("shipments/:id/ship")
  async ship(@Param("id") id: string, @Headers("authorization") authorization?: string) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        requireHumanWithCapability(ctx, "shipment.confirm", "当前角色不能确认发货");
        const print = this.attach(kernel);
        // 箱、差异、数量、收货地址的硬闸在内核里（markShipped）：
        // HTTP、智能体、工具共用一个入口，规则只有一处，命中即 422。
        const shipment = await kernel.orderShipments.markShipped(id, ctx);
        return { shipment, view: await print.views.getShipmentView(id) };
      } catch (error) {
        if (isKernelError(error)) rethrowPrint(error);
        throw new BadRequestException(error instanceof Error ? error.message : "确认发货失败");
      }
    });
  }

  @Post("shipments/:id/boxes")
  async createBoxes(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        requireHumanWithCapability(ctx, "shipment.write", "当前角色不能装箱");
        const input = { ...(body as Record<string, unknown>), shipmentId: id };
        return await this.attach(kernel).jobs.createBoxes(input, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("shipments/:id/pick-scan")
  async pickScan(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        requireHumanWithCapability(ctx, "shipment.write", "当前角色不能扫码复核");
        const input = { ...(body as Record<string, unknown>), shipmentId: id };
        return await this.attach(kernel).jobs.pickScan(input, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("shipments/:id/verify-scan")
  async verifyScan(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        requireHumanWithCapability(ctx, "shipment.write", "当前角色不能扫码复核");
        const input = { ...(body as Record<string, unknown>), shipmentId: id };
        return await this.attach(kernel).jobs.verifyScan(input, ctx);
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/boxes/:id/reprint")
  async reprintBox(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        const parsed = body as { reason?: string; copies?: number; printerId?: string | null };
        const reason = ReprintReason.safeParse(parsed.reason);
        if (!reason.success) {
          throw new BadRequestException({
            error: { code: "PRINT_REPRINT_REASON_REQUIRED", message: "补打必须选择原因" },
          });
        }
        const result = await this.attach(kernel).jobs.reprintBox(
          id,
          {
            reason: reason.data,
            ...(parsed.copies ? { copies: parsed.copies } : {}),
            ...(parsed.printerId ? { printerId: parsed.printerId } : {}),
          },
          ctx,
        );
        return result;
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/boxes/:id/void")
  async voidBox(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        const reason =
          typeof (body as { reason?: unknown }).reason === "string"
            ? (body as { reason: string }).reason
            : "人工作废";
        return { shipment: await this.attach(kernel).jobs.voidBox(id, reason, ctx) };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }

  @Post("print/boxes/:id/resolve-discrepancy")
  async resolveDiscrepancy(
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("authorization") authorization?: string,
  ) {
    return this.human.run(authorization, this.kernel, async (kernel, ctx) => {
      try {
        const note =
          typeof (body as { note?: unknown }).note === "string"
            ? (body as { note: string }).note
            : "";
        return {
          shipment: await this.attach(kernel).jobs.resolveDiscrepancy(id, note, ctx),
        };
      } catch (error) {
        rethrowPrint(error);
      }
    });
  }
}

/**
 * 打印代理 HTTP 面（token 只能打印，不能读业务数据）。
 * 不挂 HUMAN_ACTOR，也不暴露任何 /customers /orders 读写。
 */
@Controller("api/print/agent")
export class PrintAgentController {
  constructor(@Inject(PrintAgentAuthService) private readonly auth: PrintAgentAuthService) {}

  private bearer(authorization: string | undefined): string {
    const match = /^Bearer\s+(.+)$/i.exec(authorization ?? "");
    if (!match?.[1]) throw new UnauthorizedException("缺少打印代理 token");
    return match[1];
  }

  @Get("me")
  async me(@Headers("authorization") authorization?: string) {
    return this.withAgent(authorization, (db, identity) =>
      new PrintDeviceService(db, identity.tenantId).getAgent(identity.agentId),
    );
  }

  @Post("heartbeat")
  async heartbeat(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.withAgent(authorization, (db, identity) =>
      new PrintDeviceService(db, identity.tenantId).heartbeat(identity.agentId, body),
    );
  }

  @Post("claim")
  async claim(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.withAgent(authorization, async (db, identity) => {
      const limit =
        typeof (body as { limit?: unknown }).limit === "number"
          ? (body as { limit: number }).limit
          : 5;
      const jobs = printJobsFor(db, identity.tenantId);
      return { jobs: await jobs.claim(identity.agentId, Math.min(Math.max(limit, 1), 20)) };
    });
  }

  @Post("result")
  async result(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    return this.withAgent(authorization, async (db, identity) => {
      const jobs = printJobsFor(db, identity.tenantId);
      return { job: await jobs.report(identity.agentId, body) };
    });
  }

  private async withAgent<T>(
    authorization: string | undefined,
    fn: (db: AgentDb, identity: AgentIdentity) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.auth.withToken(this.bearer(authorization), fn);
    } catch (error) {
      rethrowPrint(error);
    }
  }
}
