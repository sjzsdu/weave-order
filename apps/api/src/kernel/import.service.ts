import { randomUUID } from "node:crypto";
import {
  customerContexts,
  customers,
  itemTimelineEvents,
  quoteItems,
  quoteShareMessageOutbox,
  quoteShares,
  quotes,
  sampleTextEmbeddings,
  sampleShipmentItems,
  sampleShipments,
  samples,
} from "@weave-order/db";
import type { Db, Tx } from "@weave-order/db";
import {
  CustomerImportRow,
  ImportBatch,
  ImportBatchResult,
  SampleImportRow,
} from "@weave-order/schema";
import type {
  CreateCustomerInput,
  CreateSampleInput,
  CustomerContextImport,
  ImportBatchError,
  ImportBatchResult as ImportResult,
  ImportRowReceipt,
  ZodIssueSummary,
} from "@weave-order/schema";
import { ZodError } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { appendAudit } from "./audit";
import type { KernelContext } from "./audit";
import { requireCapabilityOfActor, requireHumanWithCapability } from "./capability-gate";
import type { CustomerService } from "./customers.service";
import { errorChainMessage, isKernelError } from "./errors";
import type { SampleIndexService } from "./sample-index.service";
import type { SampleService } from "./samples.service";

interface ValidatedCustomer {
  kind: "customer";
  row: number;
  key: string;
  customer: CreateCustomerInput;
  context?: CustomerContextImport;
}

interface ValidatedSample {
  kind: "fabric_sample";
  row: number;
  key: string;
  sample: CreateSampleInput;
}

type ValidatedRow = ValidatedCustomer | ValidatedSample;

/** 导入选项：默认口径不变，只有显式开关才允许替换库中同 code 的旧行。 */
export interface ImportOptions {
  /**
   * 重置已存在的同 code 行：在同一事务内先删除旧客户 / 样品（含客户上下文与
   * 样品向量），以及引用它们的报价、寄样单与明细，再写入新行。默认关闭；
   * 关闭时库中已有 code 仍按 `DUPLICATE_IN_DB` 整批拒绝。任何删除或写入失败
   * 都会整批回滚，旧数据不会丢一半。
   *
   * 打开它是一次不可逆动作，所以写入方额外受限：批次带样品要「人 + `sample.write`」，
   * 带客户要「人 + `resource.merge`」（详见 `execute` 的写闸与两个 denial 函数）。
   */
  resetExisting?: boolean;
  /**
   * 只做校验与库内冲突预检，不写库（`import.preview` 工具走这里）。
   * 返回的 `imported*` 是「将会导入」的数量，`committed` 恒为 false。
   */
  preview?: boolean;
}

/**
 * 样品导入的写闸（WAN-361）：返回拒绝文案，放行返回 `null`。
 *
 * 导入是样品写的**旁路入口**：`insertWithin` 自己不带闸（它是批量写入的共用底层），
 * `execute` 原先只判「写入方是不是人」，于是 `sample.write` 能力表之外的角色
 * （VIEWER / SALES / FINANCE）与缺 role 的 HUMAN 都能批量建样品。
 * 所以口径必须与 `SampleService.create` 的 `assertCanWriteSamples` 完全一致：
 * 缺 role 的 `HUMAN` 拒，有 role 一律回到 `hasCapability`，
 * 缺 role 的 `AGENT` / `SYSTEM` 按「Agent 可写」口径放行（同一把 helper）。
 * 后者今天到不了这里——入口那一段「必须人类发起」先拒了所有非 HUMAN——
 * 保持同口径是为了让两处判定不出现第二套规则。
 *
 * `resetExisting` 单独叠「人 + 能力」：重置会在同一事务里删掉库中同 code 的旧行，
 * 属不可逆动作，只能由人来，带 role 的智能体同样拒（与客户合并同一口径）。
 * 它现在同样在「必须人类发起」之后，但这两条判定必须都在写入之前、且都写在
 * 入口处：哪天入口闸放宽，删除重导也不能跟着变成智能体可写。
 *
 * 文案不复用样品写的那条：这里的动作是「导入」，使用者要能分辨是哪一个入口拒的。
 */
function sampleImportDenial(ctx: KernelContext, resetExisting: boolean): string | null {
  try {
    requireCapabilityOfActor(
      ctx,
      "sample.write",
      "当前角色没有导入样品的权限（需要样品管理员 / 经理 / 老板）",
    );
    if (resetExisting) {
      requireHumanWithCapability(
        ctx,
        "sample.write",
        "重置导入会删除库中同 code 的旧行，必须由具备样品写权限的人发起",
      );
    }
    return null;
  } catch (error) {
    // 两把 helper 的契约是抛 `KernelError`；导入的对外契约是「整批 + 可判别回执」，
    // 所以这里把拒绝翻译成 batchError，而不是把内核错误透到调用方。
    if (isKernelError(error) && error.code === "PERMISSION_DENIED") return error.message;
    throw error;
  }
}

/**
 * 客户侧的重置导入闸（WAN-366）：`resetExisting` 删的是整段客户历史，不只一行。
 *
 * WAN-361 只给样品侧叠了「人 + 能力」，客户侧于是留了一条旁路：批次只含 customers
 * 且 `resetExisting` 时，`execute` 不叠任何能力判定，只靠入口那道「必须人类发起」。
 * 于是任何 HUMAN——包括完全不参与业务写入的 `VIEWER`——都能在同一个事务里不可逆地
 * 删掉该客户的 quotes（含明细、分享投影与投递行）、sample_shipments（含明细）、
 * customer_contexts 与客户行本身。
 *
 * 能力键用既有的 `resource.merge`，不新增 `customer.delete`：它的产品定义就是
 * 「合并客户/样品（不可逆动作，默认只有老板）」，客户合并已经在用它；本单的删除重导
 * 在不可逆性上与合并同一层、且删得更深，走同一把 helper 才不会有第二套规则。
 *
 * 位置与样品闸一致：必须在任何 DB 读写之前（含只读预检）。文案同样不复用样品侧那条：
 * 使用者要能分辨是哪一侧的动作被拒。
 */
function customerImportResetDenial(ctx: KernelContext): string | null {
  try {
    requireHumanWithCapability(
      ctx,
      "resource.merge",
      "重置导入会删除库中同 code 的客户及其报价、寄样单，必须由具备客户合并权限的人发起",
    );
    return null;
  } catch (error) {
    if (isKernelError(error) && error.code === "PERMISSION_DENIED") return error.message;
    throw error;
  }
}

function issuesOf(error: ZodError): ZodIssueSummary[] {
  return error.issues.map((issue) => ({
    path: issue.path.map((segment) => (typeof segment === "number" ? segment : String(segment))),
    code: issue.code,
    message: issue.message,
  }));
}

/** 从 unknown 行里取业务 code 做回执标识；取不到就退回行号，不用 any。 */
function rowKey(raw: unknown, row: number): string {
  if (typeof raw === "object" && raw !== null && "code" in raw) {
    const code: unknown = raw.code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return `#${row}`;
}

function buildResult(args: {
  committed: boolean;
  batchError: ImportBatchError | null;
  totalRows: number;
  rows: ImportRowReceipt[];
  importedCustomers: number;
  importedSamples: number;
  correlationId: string | null;
}): ImportResult {
  const okRows = args.rows.filter((receipt) => receipt.ok).length;
  return ImportBatchResult.parse({
    committed: args.committed,
    batchError: args.batchError,
    totalRows: args.totalRows,
    okRows,
    rejectedRows: args.rows.length - okRows,
    importedCustomers: args.importedCustomers,
    importedSamples: args.importedSamples,
    correlationId: args.correlationId,
    rows: args.rows,
  });
}

/**
 * 写闸拒绝的可判别回执：整批未被处理，所以没有行回执、也没有「部分成功」的数字。
 *
 * 三道闸（非 HUMAN 入口闸 / 样品写闸 / 客户重置闸）共用同一形状：三份拷贝迟早会在
 * 某次改动里各自漂移，调用方就得按「是哪一道拒的」分情况解析。
 */
function deniedBatch(message: string): ImportResult {
  return buildResult({
    committed: false,
    batchError: { code: "PERMISSION_DENIED", message },
    totalRows: 0,
    rows: [],
    importedCustomers: 0,
    importedSamples: 0,
    correlationId: null,
  });
}

/**
 * 数据导入内核服务 —— 业务表（customers / customer_contexts / samples /
 * sample_text_embeddings / audit_log）的唯一批量写入者。
 *
 * 口径：**整批原子、全量校验、单事务回滚（all-or-nothing）**。
 * 0. 写入方：人类发起；批次里带样品时额外按 `sample.write` 判能力（导入是样品写的
 *    旁路入口，不能只判「是不是人」），`resetExisting` 再叠「人 + 能力」；批次里带
 *    客户且 `resetExisting` 时按 `resource.merge` 判「人 + 能力」（删重导会连带清掉
 *    该客户的报价与寄样历史，与客户合并同一层）；
 * 1. 信封 + 每行用 `packages/schema` 的 Zod 契约严格 `.strict()` 校验（纯，零写入）；
 * 2. 批内 code 重复、库中已有 code 做可判别回执（只读预检）；
 * 3. 任一行被拒 => 整批不提交，一行不落，绝不半途留脏数据；
 * 4. 全部通过 => 一个 `db.transaction` 写入所有行 + 同事务 HUMAN 审计（共用一个
 *    correlationId）；任何写入失败，整个事务回滚，仍是一行不落。
 * 无论提交与否，每一行都有可判别回执（成功 / 具体失败码），便于修正后重导。
 */
export class ImportService {
  constructor(
    private readonly db: Db,
    private readonly customerService: CustomerService,
    private readonly sampleService: SampleService,
    private readonly sampleIndex: SampleIndexService,
    private readonly tenantId: string,
  ) {}

  async execute(
    input: unknown,
    ctx: KernelContext,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    // 导入写账本必须人类发起（与 confirm / reject 同一守卫）。
    if (ctx.actor.type !== "HUMAN") {
      return deniedBatch("数据导入必须由人类发起（HUMAN 上下文）");
    }

    // ① 信封校验（结构 / 规模 / strict）
    const envelope = ImportBatch.safeParse(input);
    if (!envelope.success) {
      return buildResult({
        committed: false,
        batchError: {
          code: "INVALID_BATCH",
          message: "导入批次结构不合法",
          issues: issuesOf(envelope.error),
        },
        totalRows: 0,
        rows: [],
        importedCustomers: 0,
        importedSamples: 0,
        correlationId: null,
      });
    }

    const rawCustomers = envelope.data.customers;
    const rawSamples = envelope.data.samples;
    const totalRows = rawCustomers.length + rawSamples.length;
    if (totalRows === 0) {
      return buildResult({
        committed: false,
        batchError: { code: "INVALID_BATCH", message: "导入批次为空（至少一行）", issues: [] },
        totalRows: 0,
        rows: [],
        importedCustomers: 0,
        importedSamples: 0,
        correlationId: null,
      });
    }
    const receipts: ImportRowReceipt[] = [];
    const validated: ValidatedRow[] = [];

    // ② 写闸（WAN-361 / WAN-366）：批次想写什么就判什么。
    //    位置必须早于下面的一切 DB 读写（含只读预检）：越权进来的行与审计
    //    无法靠重试抹掉，判晚了只剩「事后清理」。
    //    用 `rawSamples` / `rawCustomers` 而不是校验通过的行数：坏行也属于「这一批想写」。
    const resetExisting = options.resetExisting === true;
    if (rawSamples.length > 0) {
      const denial = sampleImportDenial(ctx, resetExisting);
      if (denial !== null) return deniedBatch(denial);
    }
    // 客户侧只在「重置」时收紧：普通导入的客户写入方口径不变（SALES 仍可导客户）。
    // 混合批次同样适用——`resetWithin` 只要看到待替换的客户就会连带清报价与寄样单，
    // 所以判定看的是「批里有客户 + 要重置」，而不是「整批只有客户」。
    if (rawCustomers.length > 0 && resetExisting) {
      const denial = customerImportResetDenial(ctx);
      if (denial !== null) return deniedBatch(denial);
    }

    // ③ 逐行 Zod 严格校验（纯）
    for (const [row, raw] of rawCustomers.entries()) {
      const key = rowKey(raw, row);
      const parsed = CustomerImportRow.safeParse(raw);
      if (!parsed.success) {
        receipts.push({
          ok: false,
          kind: "customer",
          row,
          key,
          error: {
            code: "INVALID_INPUT",
            message: "客户行未通过契约校验",
            issues: issuesOf(parsed.error),
          },
        });
        continue;
      }
      const { context, ...customer } = parsed.data;
      validated.push({ kind: "customer", row, key, customer, context });
    }
    for (const [row, raw] of rawSamples.entries()) {
      const key = rowKey(raw, row);
      const parsed = SampleImportRow.safeParse(raw);
      if (!parsed.success) {
        receipts.push({
          ok: false,
          kind: "fabric_sample",
          row,
          key,
          error: {
            code: "INVALID_INPUT",
            message: "样品行未通过契约校验",
            issues: issuesOf(parsed.error),
          },
        });
        continue;
      }
      validated.push({ kind: "fabric_sample", row, key, sample: parsed.data });
    }

    // ④ 批内 code 重复（按 kind 分命名空间；首个保留，后续判 DUPLICATE_IN_BATCH）
    const seen = new Map<string, number>();
    const deduped: ValidatedRow[] = [];
    for (const entry of validated) {
      const code = entry.kind === "customer" ? entry.customer.code : entry.sample.code;
      const mapKey = `${entry.kind}:${code}`;
      const first = seen.get(mapKey);
      if (first !== undefined) {
        receipts.push({
          ok: false,
          kind: entry.kind,
          row: entry.row,
          key: entry.key,
          error: {
            code: "DUPLICATE_IN_BATCH",
            message: `批次内 code 重复：${code}`,
            conflictsWithRow: first,
          },
        });
        continue;
      }
      seen.set(mapKey, entry.row);
      deduped.push(entry);
    }

    // ⑤ 库中已有 code（只读预检，可判别回执；唯一约束仍是并发兜底）
    const existingCustomers = new Map<string, string>();
    const existingSamples = new Map<string, string>();
    const customerCodes = deduped
      .filter((entry): entry is ValidatedCustomer => entry.kind === "customer")
      .map((entry) => entry.customer.code);
    const sampleCodes = deduped
      .filter((entry): entry is ValidatedSample => entry.kind === "fabric_sample")
      .map((entry) => entry.sample.code);
    if (customerCodes.length > 0) {
      const rows = await this.db
        .select({ id: customers.id, code: customers.code })
        .from(customers)
        .where(and(inArray(customers.code, customerCodes), eq(customers.tenantId, this.tenantId)));
      for (const row of rows) existingCustomers.set(row.code, row.id);
    }
    if (sampleCodes.length > 0) {
      const rows = await this.db
        .select({ id: samples.id, code: samples.code })
        .from(samples)
        .where(and(inArray(samples.code, sampleCodes), eq(samples.tenantId, this.tenantId)));
      for (const row of rows) existingSamples.set(row.code, row.id);
    }
    const checked: ValidatedRow[] = [];
    for (const entry of deduped) {
      const code = entry.kind === "customer" ? entry.customer.code : entry.sample.code;
      const map = entry.kind === "customer" ? existingCustomers : existingSamples;
      const existingId = map.get(code);
      if (existingId !== undefined) {
        if (!resetExisting) {
          receipts.push({
            ok: false,
            kind: entry.kind,
            row: entry.row,
            key: entry.key,
            error: {
              code: "DUPLICATE_IN_DB",
              message: `库中已存在同 code：${code}`,
              existingId,
            },
          });
          continue;
        }
        // 重置模式：旧行在写入事务内先删后插，这里不再判为重复。
      }
      checked.push(entry);
    }

    // ⑥ 任一行被拒 => 整批不提交（零写入）。通过校验的行也给出 ok 回执。
    if (receipts.some((receipt) => !receipt.ok)) {
      for (const entry of checked) {
        receipts.push({ ok: true, kind: entry.kind, row: entry.row, key: entry.key });
      }
      return buildResult({
        committed: false,
        batchError: {
          code: "BATCH_REJECTED",
          message: "存在坏行或重复行，整批未提交（一行不落）",
          rejectedRows: receipts.filter((receipt) => !receipt.ok).length,
        },
        totalRows,
        rows: receipts,
        importedCustomers: 0,
        importedSamples: 0,
        correlationId: null,
      });
    }

    // ⑥.5 预览：校验与库内冲突都判完、整批可写，但不落库。
    if (options.preview === true) {
      return buildResult({
        committed: false,
        batchError: null,
        totalRows,
        rows: checked.map((entry) => ({
          ok: true,
          kind: entry.kind,
          row: entry.row,
          key: entry.key,
        })),
        importedCustomers: checked.filter((entry) => entry.kind === "customer").length,
        importedSamples: checked.filter((entry) => entry.kind === "fabric_sample").length,
        correlationId: null,
      });
    }

    // ⑦ 单事务原子写入（向量不在这里算：提交后统一 reindex，模型慢/抖动不拖垮导入）
    const correlationId = randomUUID();
    const fullCtx: KernelContext = { ...ctx, correlationId };
    // 事务提交后才会被赋值；失败分支保持空数组（下面走不到 reindex 也会是安全的）。
    let importedSampleIdsForReindex: string[] = [];
    try {
      const importedSampleIds: string[] = [];
      await this.db.transaction(async (tx) => {
        if (resetExisting) {
          await this.resetWithin(tx, existingCustomers, existingSamples, fullCtx);
        }
        for (const entry of checked) {
          if (entry.kind === "customer") {
            await this.customerService.insertWithin(tx, entry.customer, fullCtx, entry.context);
          } else {
            const sample = await this.sampleService.insertWithin(tx, entry.sample, fullCtx);
            importedSampleIds.push(sample.id);
          }
        }
      });
      // 与事务同一作用域：只有提交成功才拿得到这批 id。
      importedSampleIdsForReindex = importedSampleIds;
    } catch (error) {
      const message = errorChainMessage(error);
      const failed: ImportRowReceipt[] = checked.map((entry) => ({
        ok: false,
        kind: entry.kind,
        row: entry.row,
        key: entry.key,
        error: {
          code: "WRITE_FAILED",
          message: `整批已回滚：${message}`.slice(0, 500),
        },
      }));
      return buildResult({
        committed: false,
        batchError: {
          code: "WRITE_FAILED",
          message: `写入失败，整批事务回滚：${message}`.slice(0, 500),
        },
        totalRows,
        rows: failed,
        importedCustomers: 0,
        importedSamples: 0,
        correlationId: null,
      });
    }

    // ⑧ 提交后补索引：只补本次导入的新样行，不全租户重算；失败不回滚导入，但留审计。
    try {
      const reindex = await this.sampleIndex.reindexSamples(importedSampleIdsForReindex);
      if (reindex.failures.length > 0) {
        await appendAudit(
          this.db,
          fullCtx,
          {
            action: "SAMPLE_INDEX_FAILED",
            entityType: "tenant",
            entityId: this.tenantId,
            after: {
              source: "import",
              failed: reindex.failures.length,
              indexed: reindex.indexed,
              samples: reindex.failures.slice(0, 20).map((failure) => ({
                sampleId: failure.sampleId,
                code: failure.code,
                message: failure.message,
              })),
            },
          },
          this.tenantId,
        );
      }
    } catch (error) {
      await appendAudit(
        this.db,
        fullCtx,
        {
          action: "SAMPLE_INDEX_FAILED",
          entityType: "tenant",
          entityId: this.tenantId,
          after: {
            source: "import",
            message: errorChainMessage(error).slice(0, 500),
          },
        },
        this.tenantId,
      ).catch(() => undefined);
    }

    const okReceipts: ImportRowReceipt[] = checked.map((entry) => ({
      ok: true,
      kind: entry.kind,
      row: entry.row,
      key: entry.key,
    }));
    return buildResult({
      committed: true,
      batchError: null,
      totalRows,
      rows: okReceipts,
      importedCustomers: checked.filter((entry) => entry.kind === "customer").length,
      importedSamples: checked.filter((entry) => entry.kind === "fabric_sample").length,
      correlationId,
    });
  }

  /**
   * 重置模式：在同一事务内删除待替换的旧实体及其引用记录。
   * 引用记录仅限「引用了这些客户 / 样品」的报价与寄样单（连同明细），
   * 不触碰其它业务数据；每删一个旧实体都写同事务 `IMPORT_RESET` 审计。
   * 任何删除失败 => 整个事务回滚，旧数据与新导入都不会半途落库。
   */
  private async resetWithin(
    tx: Tx,
    existingCustomers: Map<string, string>,
    existingSamples: Map<string, string>,
    ctx: KernelContext,
  ): Promise<void> {
    const customerIds = [...existingCustomers.values()];
    const sampleIds = [...existingSamples.values()];
    if (customerIds.length === 0 && sampleIds.length === 0) return;

    const quoteIds = new Set<string>();
    const shipmentIds = new Set<string>();
    if (customerIds.length > 0) {
      const quoteRows = await tx
        .select({ id: quotes.id })
        .from(quotes)
        .where(and(inArray(quotes.customerId, customerIds), eq(quotes.tenantId, this.tenantId)));
      for (const row of quoteRows) quoteIds.add(row.id);
      const shipmentRows = await tx
        .select({ id: sampleShipments.id })
        .from(sampleShipments)
        .where(
          and(
            inArray(sampleShipments.customerId, customerIds),
            eq(sampleShipments.tenantId, this.tenantId),
          ),
        );
      for (const row of shipmentRows) shipmentIds.add(row.id);
    }
    if (sampleIds.length > 0) {
      const quoteRows = await tx
        .select({ id: quoteItems.quoteId })
        .from(quoteItems)
        .where(inArray(quoteItems.sampleId, sampleIds));
      for (const row of quoteRows) quoteIds.add(row.id);
      const shipmentRows = await tx
        .select({ id: sampleShipmentItems.shipmentId })
        .from(sampleShipmentItems)
        .where(inArray(sampleShipmentItems.sampleId, sampleIds));
      for (const row of shipmentRows) shipmentIds.add(row.id);
    }

    // 先删引用记录（明细 → 主单），再删客户上下文 / 样品向量，最后删主实体。
    if (quoteIds.size > 0) {
      const ids = [...quoteIds];
      await tx.delete(quoteItems).where(inArray(quoteItems.quoteId, ids));
      // 投递行必须先显式删掉：它的两个外键都是 RESTRICT，不允许被级联静默抹掉。
      await this.deleteShareDeliveries(tx, ids, ctx);
      await tx.delete(quotes).where(inArray(quotes.id, ids));
      for (const id of ids) {
        await appendAudit(
          tx,
          ctx,
          { action: "IMPORT_RESET", entityType: "quote", entityId: id },
          this.tenantId,
        );
      }
    }
    if (shipmentIds.size > 0) {
      const ids = [...shipmentIds];
      await tx.delete(sampleShipmentItems).where(inArray(sampleShipmentItems.shipmentId, ids));
      await tx.delete(sampleShipments).where(inArray(sampleShipments.id, ids));
      for (const id of ids) {
        await appendAudit(
          tx,
          ctx,
          {
            action: "IMPORT_RESET",
            entityType: "sample_shipment",
            entityId: id,
          },
          this.tenantId,
        );
      }
    }
    if (customerIds.length > 0) {
      await tx.delete(customerContexts).where(inArray(customerContexts.customerId, customerIds));
      await tx.delete(customers).where(inArray(customers.id, customerIds));
      for (const [code, id] of existingCustomers) {
        await appendAudit(
          tx,
          ctx,
          {
            action: "IMPORT_RESET",
            entityType: "customer",
            entityId: id,
            before: { code },
          },
          this.tenantId,
        );
      }
    }
    if (sampleIds.length > 0) {
      await tx
        .delete(sampleTextEmbeddings)
        .where(inArray(sampleTextEmbeddings.sampleId, sampleIds));
      await tx.delete(samples).where(inArray(samples.id, sampleIds));
      for (const [code, id] of existingSamples) {
        await appendAudit(
          tx,
          ctx,
          {
            action: "IMPORT_RESET",
            entityType: "fabric_sample",
            entityId: id,
            before: { code },
          },
          this.tenantId,
        );
      }
    }
  }

  /**
   * 删报价前显式清理客户留言投影行与投递行。
   *
   * 两张表的外键全是 RESTRICT（投影行：`event_id` → 留言事实、`share_id` → 分享链接、
   * `customer_id` → 客户；投递行：`event_id` → 留言事实、`share_id` → 分享链接、
   * `customer_id` → 客户）：它们是事实链的一环，不允许被 `delete(quotes)` /
   * `delete(customers)` 的级联静默抹掉。
   *
   * 契约口径（C-001「兼容与迁移」）：同一事务内**先删投影行、再删投递行**，
   * 逐条写 `IMPORT_RESET` 审计（记录被删的投影行 / 投递行与 `eventId`），
   * 随后才删报价——删除顺序保证 RESTRICT 不触发 23503。
   * 除这条显式路径外，任何删除仍被数据库拒绝。
   */
  private async deleteShareDeliveries(
    tx: Tx,
    quoteIds: string[],
    ctx: KernelContext,
  ): Promise<void> {
    if (quoteIds.length === 0) return;
    const shareRows = await tx
      .select({ id: quoteShares.id })
      .from(quoteShares)
      .where(and(inArray(quoteShares.quoteId, quoteIds), eq(quoteShares.tenantId, this.tenantId)));
    const shareIds = shareRows.map((row) => row.id);
    if (shareIds.length === 0) return;

    // 投影行先删：它的外键同样全是 RESTRICT，删晚了会先撞 23503。
    const projectionRows = await tx
      .select({
        id: itemTimelineEvents.id,
        eventId: itemTimelineEvents.eventId,
        shareId: itemTimelineEvents.shareId,
        itemId: itemTimelineEvents.itemId,
        assigneeId: itemTimelineEvents.assigneeId,
      })
      .from(itemTimelineEvents)
      .where(
        and(
          inArray(itemTimelineEvents.shareId, shareIds),
          eq(itemTimelineEvents.tenantId, this.tenantId),
        ),
      );
    if (projectionRows.length > 0) {
      await tx.delete(itemTimelineEvents).where(
        inArray(
          itemTimelineEvents.id,
          projectionRows.map((row) => row.id),
        ),
      );
      for (const row of projectionRows) {
        await appendAudit(
          tx,
          ctx,
          {
            action: "IMPORT_RESET",
            entityType: "item_timeline_events",
            entityId: row.id,
            before: {
              eventId: row.eventId,
              shareId: row.shareId,
              itemId: row.itemId,
              assigneeId: row.assigneeId,
            },
          },
          this.tenantId,
        );
      }
    }

    const deliveryRows = await tx
      .select({
        id: quoteShareMessageOutbox.id,
        eventId: quoteShareMessageOutbox.eventId,
        shareId: quoteShareMessageOutbox.shareId,
        assigneeId: quoteShareMessageOutbox.assigneeId,
      })
      .from(quoteShareMessageOutbox)
      .where(
        and(
          inArray(quoteShareMessageOutbox.shareId, shareIds),
          eq(quoteShareMessageOutbox.tenantId, this.tenantId),
        ),
      );
    if (deliveryRows.length === 0) return;

    await tx.delete(quoteShareMessageOutbox).where(
      inArray(
        quoteShareMessageOutbox.id,
        deliveryRows.map((row) => row.id),
      ),
    );
    for (const row of deliveryRows) {
      await appendAudit(
        tx,
        ctx,
        {
          action: "IMPORT_RESET",
          entityType: "quote_share_message_outbox",
          entityId: row.id,
          before: {
            eventId: row.eventId,
            shareId: row.shareId,
            assigneeId: row.assigneeId,
          },
        },
        this.tenantId,
      );
    }
  }
}
