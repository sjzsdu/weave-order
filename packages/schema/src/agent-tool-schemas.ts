import type { JsonValue } from "./domain";

/**
 * 工具入参 / 出参的机器可读契约（C-004 §工具注册）。
 *
 * 工具目录只描述「能不能调、要什么能力、是否要确认卡」；模型真正决定参数时
 * 还需要知道每个工具接受哪些字段、会返回什么。这里为每个登记工具声明一份
 * JSON Schema（Draft 2020-12 子集），由 `ToolDescriptor` 携带给
 * `agent.describeTool`、会话规划 prompt 与前端工具面板。
 *
 * 纪律：
 * - 本文件只放纯数据，不 import 领域服务，避免「schema → kernel」反向依赖；
 * - 复杂列表/视图类出参用 `additionalProperties: true` 的开放对象，
 *   只约定能稳定承诺的字段，不把内部行结构复制一遍；
 * - 输入结构以领域内核的 Zod 契约为准，这里不新增比内核更宽松的必填项。
 */

export interface ToolIoContract {
  readonly input: JsonValue;
  readonly output: JsonValue;
}

type JsonSchema = { [key: string]: JsonValue };
type Props = { [key: string]: JsonValue };

const uuid: JsonSchema = { type: "string", format: "uuid" };
const text: JsonSchema = { type: "string", minLength: 1 };
const limit: JsonSchema = { type: "integer", minimum: 1, maximum: 50 };
const timestamp: JsonSchema = { type: "string", format: "date-time" };

const money: JsonSchema = {
  type: "object",
  description: "金额：整数分 + 币种",
  properties: {
    amount: { type: "integer", description: "最小货币单位（分）" },
    currency: { type: "string", enum: ["CNY", "USD", "EUR", "HKD"] },
  },
  required: ["amount", "currency"],
  additionalProperties: false,
};

const quantity: JsonSchema = {
  type: "object",
  description: "数量：数值 + 计量单位",
  properties: {
    value: { type: "number", exclusiveMinimum: 0 },
    unit: { type: "string", enum: ["meter", "kilogram", "yard", "piece"] },
  },
  required: ["value", "unit"],
  additionalProperties: false,
};

/** 逐字段更新单行（与 `UpdateResourceFieldInput` 同构）。 */
const resourceField: JsonSchema = {
  type: "object",
  properties: {
    fieldName: { type: "string", minLength: 1, maxLength: 64 },
    value: { description: "字段值，可为字符串、数字、布尔或对象" },
  },
  required: ["fieldName", "value"],
  additionalProperties: false,
};

/** 带出处的字段候选（与 `DraftFieldInput` 同构）。 */
const draftField: JsonSchema = {
  type: "object",
  properties: {
    fieldName: { type: "string", minLength: 1, maxLength: 64 },
    value: { description: "字段值，可为字符串、数字、布尔或对象" },
    sourceKind: {
      type: "string",
      enum: ["bizcard", "label", "history", "manual", "llm"],
    },
    sourceId: uuid,
  },
  required: ["fieldName", "value"],
  additionalProperties: false,
};

const toolDescriptor: JsonSchema = {
  type: "object",
  description: "工具契约",
  properties: {
    toolKey: text,
    group: text,
    label: text,
    writeLevel: { type: "string", enum: ["READ", "DRAFT", "ACTION", "TERMINAL"] },
    requiredCapability: { type: ["string", "null"] },
    auditAction: { type: ["string", "null"] },
    timeoutMs: { type: "integer", minimum: 1 },
    description: text,
    inputSchema: { type: "object", description: "入参 JSON Schema" },
    outputSchema: { type: "object", description: "出参 JSON Schema" },
  },
  required: ["toolKey", "group", "label", "writeLevel", "timeoutMs", "description"],
  additionalProperties: false,
};

/** 入参：默认严格（不接受未声明字段），与内核 Zod `.strict()` 保持一致。 */
function inputOf(
  description: string,
  properties: Props = {},
  required: string[] = [],
  additionalProperties = false,
): JsonValue {
  return {
    type: "object",
    description,
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties,
  };
}

/** 出参：只承诺稳定字段，允许领域视图追加只读字段。 */
function outputOf(description: string, properties: Props = {}): JsonValue {
  return {
    type: "object",
    description,
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    additionalProperties: true,
  };
}

function listOf(description: string, items: JsonSchema = { type: "object" }): JsonValue {
  return { type: "array", description, items };
}

const quoteLine: JsonSchema = {
  type: "object",
  properties: {
    fabricSampleId: uuid,
    quantity,
    unitPrice: money,
    notes: { type: "string", maxLength: 500 },
  },
  required: ["fabricSampleId", "quantity", "unitPrice"],
  additionalProperties: false,
};

const revisedQuoteLine: JsonSchema = {
  type: "object",
  description: "按 0-based 行号修改报价行，至少给一个字段",
  properties: {
    lineIndex: { type: "integer", minimum: 0 },
    fabricSampleId: uuid,
    quantity,
    unitPrice: money,
    description: { type: "string", minLength: 1, maxLength: 255 },
  },
  required: ["lineIndex"],
  additionalProperties: false,
};

/** 改稿公共入参：四个改稿工具最终都走 `quotes.reviseDraft`。 */
const reviseQuoteProperties: Props = {
  quoteId: uuid,
  baseVersion: { type: "integer", minimum: 1 },
  source: { type: "string", enum: ["INLINE", "FORM", "CHAT"] },
  instruction: { type: "string", minLength: 1, maxLength: 4000 },
  reasonId: { type: ["string", "null"], format: "uuid" },
  lines: { type: "array", items: revisedQuoteLine, minItems: 1, maxItems: 200 },
  addItems: { type: "array", items: quoteLine, minItems: 1, maxItems: 50 },
  validityDays: { type: "integer", minimum: 1, maximum: 365 },
  remarks: { type: ["string", "null"], maxLength: 2000 },
};

const revisedQuoteDescription = "改稿至少修改一个字段；金额与版本由内核重算，模型只能给建议值。";

export const TOOL_IO_SCHEMAS: Readonly<Record<string, ToolIoContract>> = {
  // 元工具
  "agent.searchTools": {
    input: inputOf("按自然语言检索可用工具。", { query: text }),
    output: outputOf("命中的工具契约列表。", {
      tools: { type: "array", items: toolDescriptor },
    }),
  },
  "agent.describeTool": {
    input: inputOf("查看一个工具的完整契约。", { toolKey: text }, ["toolKey"]),
    output: outputOf("工具契约；未登记或无权时 tool 为 null。", {
      tool: { oneOf: [toolDescriptor, { type: "null" }] },
    }),
  },
  "agent.explainError": {
    input: inputOf("把机器错误码翻译成人话。", { errorCode: text }, ["errorCode"]),
    output: outputOf("错误原因与下一步建议。", {
      reason: text,
      next: text,
    }),
  },

  // 客户与联系人
  "customer.search": {
    input: inputOf("按名称、编号或联系人搜索数据范围内客户。", {
      query: text,
      limit,
    }),
    output: outputOf("客户列表。", {
      customers: listOf("客户行（档案 + 聚合数字）"),
      nextCursor: { type: ["string", "null"] },
    }),
  },
  "customer.get360": {
    input: inputOf("读取客户 360。", { customerId: uuid }, ["customerId"]),
    output: outputOf("客户档案、联系人、报价与应收概览。", {
      customer: { type: "object" },
      contacts: listOf("联系人"),
      quotes: listOf("报价"),
      receivables: listOf("应收"),
      summary: { type: "object", description: "聚合数字" },
    }),
  },
  "customer.timeline": {
    input: inputOf("读取客户动态时间线。", { customerId: uuid, limit }, ["customerId"]),
    output: listOf("业务事件"),
  },
  "contact.list": {
    input: inputOf("列出客户联系人。", { customerId: uuid }, ["customerId"]),
    output: listOf("联系人（按 PII 能力裁剪）"),
  },
  "customer.mergePreview": {
    input: inputOf(
      "预览客户合并影响，不执行合并。",
      { sourceCustomerId: uuid, targetCustomerId: uuid },
      ["sourceCustomerId", "targetCustomerId"],
    ),
    output: outputOf("合并影响与预览票据。", {
      counts: { type: "object" },
      contactConflicts: listOf("不会迁移的联系人及原因"),
      previewToken: text,
      expiresAt: timestamp,
    }),
  },
  "customer.createDraft": {
    input: inputOf(
      "生成待确认的客户草稿；同一 sourceId 幂等。",
      {
        sourceId: uuid,
        name: { type: "string", maxLength: 255 },
        contactName: { type: ["string", "null"], maxLength: 255 },
        contactPhone: { type: ["string", "null"], maxLength: 64 },
        contactEmail: { type: ["string", "null"], maxLength: 255 },
        tier: { type: "string", maxLength: 64 },
        fields: { type: "array", items: draftField, maxItems: 50 },
      },
      ["sourceId"],
    ),
    output: outputOf("客户草稿与逐字段状态。", {
      customer: { type: "object" },
      created: { type: "boolean" },
      fields: listOf("字段候选"),
    }),
  },
  "customer.updateDraft": {
    input: inputOf(
      "只允许修改草稿客户的字段。",
      { customerId: uuid, fields: { type: "array", items: resourceField, minItems: 1 } },
      ["customerId", "fields"],
    ),
    output: outputOf("更新后的字段状态。", { fields: listOf("字段状态") }),
  },
  "contact.add": {
    input: inputOf(
      "为客户新增联系人；首位联系人自动成为主要联系人。",
      {
        customerId: uuid,
        name: { type: "string", minLength: 1, maxLength: 255 },
        role: { type: ["string", "null"], maxLength: 64 },
        phone: { type: ["string", "null"], maxLength: 64 },
        email: { type: ["string", "null"], maxLength: 255 },
        wechat: { type: ["string", "null"], maxLength: 128 },
        note: { type: ["string", "null"], maxLength: 2000 },
        isPrimary: { type: "boolean" },
      },
      ["customerId", "name"],
    ),
    output: outputOf("联系人。", { contact: { type: "object" } }),
  },
  "contact.update": {
    input: inputOf(
      "更新联系人，至少给一个可改字段。",
      {
        contactId: uuid,
        name: { type: "string", minLength: 1, maxLength: 255 },
        role: { type: ["string", "null"], maxLength: 64 },
        phone: { type: ["string", "null"], maxLength: 64 },
        email: { type: ["string", "null"], maxLength: 255 },
        wechat: { type: ["string", "null"], maxLength: 128 },
        note: { type: ["string", "null"], maxLength: 2000 },
        isPrimary: { type: "boolean" },
      },
      ["contactId"],
    ),
    output: outputOf("联系人。", { contact: { type: "object" } }),
  },
  "customer.merge": {
    input: inputOf(
      "把源客户合并到目标客户；必须带合并预览票据，执行前需人工确认。",
      { sourceCustomerId: uuid, targetCustomerId: uuid, previewToken: text },
      ["sourceCustomerId", "targetCustomerId", "previewToken"],
    ),
    output: outputOf("合并结果与撤销窗口。", {
      customer: { type: "object" },
      moved: { type: "object" },
      skippedContactCount: { type: "integer", minimum: 0 },
      undoUntil: timestamp,
      undoToken: text,
    }),
  },

  // 样品
  "sample.search": {
    input: inputOf("按关键词搜索样品。query 传编号、名称或成分片段；列出全部样品时省略 query。", {
      query: text,
      limit,
    }),
    output: outputOf("样品列表。", {
      samples: listOf("样品"),
      nextCursor: { type: ["string", "null"] },
    }),
  },
  "sample.get": {
    input: inputOf("读取单个样品。", { sampleId: uuid }, ["sampleId"]),
    output: outputOf("样品详情。", { sample: { type: "object" } }),
  },
  "sample.findByImage": {
    input: inputOf(
      "以图搜样：传图片 MIME 与 base64。",
      { mimeType: text, base64: text, limit: { type: "integer", minimum: 1, maximum: 20 } },
      ["mimeType", "base64"],
    ),
    output: outputOf("相似样品与相似度。", { matches: listOf("相似样品") }),
  },
  "sample.findBySpec": {
    input: inputOf(
      "按关键词与成分过滤找样。",
      {
        query: { type: "string", minLength: 1, maxLength: 200 },
        composition: { type: "string", maxLength: 100 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      ["query"],
    ),
    output: outputOf("匹配样品与命中字段。", { matches: listOf("匹配样品、分数与 matchedOn") }),
  },
  "sample.priceTiers": {
    input: inputOf("读取样品分档价。", { sampleId: uuid }, ["sampleId"]),
    output: outputOf("样品分档价。", { sampleId: uuid, priceTiers: listOf("分档价") }),
  },
  "sample.shipmentHistory": {
    input: inputOf("读取样品相关寄样单。", { sampleId: uuid }, ["sampleId"]),
    output: listOf("寄样单"),
  },
  "sample.createDraft": {
    input: inputOf(
      "从标签/文本建样品草稿；同一 sourceId 幂等。",
      {
        sourceId: uuid,
        name: { type: "string", maxLength: 255 },
        composition: { type: ["string", "null"], maxLength: 255 },
        category: { type: ["string", "null"], maxLength: 64 },
        color: { type: ["string", "null"], maxLength: 64 },
        weight: {
          type: ["object", "null"],
          properties: {
            value: { type: "number" },
            unit: { type: "string", enum: ["gsm", "oz", "kgm2"] },
          },
          required: ["value", "unit"],
          additionalProperties: false,
        },
        width: {
          type: ["object", "null"],
          properties: {
            value: { type: "number" },
            unit: { type: "string", enum: ["cm", "in", "m"] },
          },
          required: ["value", "unit"],
          additionalProperties: false,
        },
        unit: { type: "string", enum: ["meter", "kilogram", "yard", "piece"] },
        costFloor: { oneOf: [money, { type: "null" }] },
        fields: { type: "array", items: draftField, maxItems: 50 },
      },
      ["sourceId"],
    ),
    output: outputOf("样品草稿与逐字段状态。", {
      sample: { type: "object" },
      created: { type: "boolean" },
      fields: listOf("字段候选"),
    }),
  },
  "sample.updateDraft": {
    input: inputOf(
      "修改样品字段；已确认样品同样走此入口，至少给一个字段。",
      {
        sampleId: uuid,
        name: { type: "string", minLength: 1, maxLength: 255 },
        composition: { type: ["string", "null"], maxLength: 255 },
        category: { type: ["string", "null"], maxLength: 64 },
        color: { type: ["string", "null"], maxLength: 64 },
        unit: { type: "string", enum: ["meter", "kilogram", "yard", "piece"] },
        status: { type: "string", enum: ["ACTIVE", "AVAILABLE", "DRAFT", "ARCHIVED"] },
        priceTiers: listOf("分档价"),
        imageKeys: { type: "array", items: text, maxItems: 20 },
        primaryImageKey: { type: ["string", "null"] },
        imageIds: { type: "array", items: uuid, maxItems: 20 },
        primaryImageId: { type: ["string", "null"], format: "uuid" },
      },
      ["sampleId"],
    ),
    output: outputOf("更新后的样品。", { sample: { type: "object" } }),
  },
  "sample.addImage": {
    input: inputOf(
      "把已直传对象存储的图片挂到样品。",
      {
        sampleId: uuid,
        objectKey: { type: "string", minLength: 1, maxLength: 512 },
        variant: { type: "string", enum: ["primary", "angle", "detail", "swatch"] },
        isPrimary: { type: "boolean" },
        mimeType: text,
        byteSize: { type: "integer", minimum: 1 },
        width: { type: ["integer", "null"] },
        height: { type: ["integer", "null"] },
        sortOrder: { type: "integer", minimum: 0 },
      },
      ["sampleId", "objectKey", "variant", "isPrimary", "mimeType", "byteSize"],
    ),
    output: outputOf("样品图片行。", { image: { type: "object" } }),
  },
  "sample.setPrimaryImage": {
    input: inputOf("设置样品主图。", { sampleId: uuid, imageId: uuid }, ["sampleId", "imageId"]),
    output: outputOf("更新后的样品。", { sample: { type: "object" } }),
  },
  "sample.archive": {
    input: inputOf("归档样品；执行前需人工确认。", { sampleId: uuid }, ["sampleId"]),
    output: outputOf("归档后的样品。", { sample: { type: "object" } }),
  },

  // 报价与寄样
  "quote.list": {
    input: inputOf("列出数据范围内报价。", { limit }),
    output: outputOf("报价列表。", { quotes: listOf("报价") }),
  },
  "quote.get": {
    input: inputOf("读取报价详情。", { quoteId: uuid }, ["quoteId"]),
    output: outputOf("报价详情。", { quote: { type: "object" }, lines: listOf("报价行") }),
  },
  "quote.history": {
    input: inputOf("读取报价版本历史。", { quoteId: uuid }, ["quoteId"]),
    output: outputOf("报价与改稿历史。", { quote: { type: "object" }, revisions: listOf("改稿") }),
  },
  "quote.shareStats": {
    input: inputOf("读取报价分享统计与事件。", { quoteId: uuid }, ["quoteId"]),
    output: outputOf("分享记录。", { shares: listOf("分享链接与访问事件") }),
  },
  "pricing.history": {
    input: inputOf("按作用域读取定价策略历史。", {
      scopeType: {
        type: "string",
        enum: ["SYSTEM", "COMPANY", "TEAM", "CUSTOMER", "CATEGORY", "PERSON"],
      },
      scopeId: text,
      limit,
    }),
    output: listOf("定价策略"),
  },
  "pricing.crossPerson": {
    input: inputOf("读取跨业务员价格（需要专项能力）。", { scopeId: text, limit }),
    output: listOf("跨业务员定价策略"),
  },
  "quote.createDraft": {
    input: inputOf(
      "生成报价草稿；金额由内核按样品与数量重算。",
      {
        customerId: uuid,
        items: { type: "array", items: quoteLine, minItems: 1, maxItems: 200 },
        currency: { type: "string", enum: ["CNY", "USD", "EUR", "HKD"] },
        itemId: uuid,
        validityDays: { type: "integer", minimum: 1, maximum: 365 },
        remarks: { type: "string", maxLength: 2000 },
      },
      ["customerId", "items", "currency"],
    ),
    output: outputOf("报价草稿。", { quote: { type: "object" } }),
  },
  "quote.updateDraft": {
    input: inputOf(`整体改稿。${revisedQuoteDescription}`, reviseQuoteProperties, [
      "quoteId",
      "baseVersion",
      "source",
      "instruction",
    ]),
    output: outputOf("改稿结果：新草稿、版本、diff 与审批要求。", {
      draft: { type: "object" },
      revision: { type: "object" },
      diff: listOf("逐行差异"),
      requirement: { type: "object" },
      escalated: { type: "boolean" },
    }),
  },
  "quote.addLines": {
    input: inputOf(`追加报价行。${revisedQuoteDescription}`, reviseQuoteProperties, [
      "quoteId",
      "baseVersion",
      "source",
      "instruction",
      "addItems",
    ]),
    output: outputOf("改稿结果。", {
      draft: { type: "object" },
      revision: { type: "object" },
      diff: listOf("逐行差异"),
      requirement: { type: "object" },
      escalated: { type: "boolean" },
    }),
  },
  "quote.setExpiry": {
    input: inputOf(`修改报价有效期。${revisedQuoteDescription}`, reviseQuoteProperties, [
      "quoteId",
      "baseVersion",
      "source",
      "instruction",
      "validityDays",
    ]),
    output: outputOf("改稿结果。", {
      draft: { type: "object" },
      revision: { type: "object" },
      diff: listOf("逐行差异"),
      requirement: { type: "object" },
      escalated: { type: "boolean" },
    }),
  },
  "quote.setRemarks": {
    input: inputOf(`修改报价备注。${revisedQuoteDescription}`, reviseQuoteProperties, [
      "quoteId",
      "baseVersion",
      "source",
      "instruction",
      "remarks",
    ]),
    output: outputOf("改稿结果。", {
      draft: { type: "object" },
      revision: { type: "object" },
      diff: listOf("逐行差异"),
      requirement: { type: "object" },
      escalated: { type: "boolean" },
    }),
  },
  "quote.suggestPrice": {
    input: inputOf(
      "建议单行报价；返回确定性依据，不直接写账本。",
      {
        customerId: uuid,
        fabricSampleId: uuid,
        quantity,
        currency: { type: "string", enum: ["CNY", "USD", "EUR", "HKD"] },
      },
      ["customerId", "fabricSampleId", "quantity", "currency"],
    ),
    output: outputOf("定价依据。", {
      pricing: { type: "object", description: "成本底线、加成与建议单价" },
    }),
  },
  "sampleShipment.createDraft": {
    input: inputOf(
      "创建寄样单草稿；内核强制草稿状态。",
      {
        customerId: uuid,
        quoteId: uuid,
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { sampleId: uuid, quantity },
            required: ["sampleId", "quantity"],
            additionalProperties: false,
          },
          minItems: 1,
          maxItems: 50,
        },
        channel: { type: "string", enum: ["COURIER", "EXPRESS", "HAND_CARRY"] },
        carrier: { type: ["string", "null"], maxLength: 128 },
        trackingNumber: { type: ["string", "null"], maxLength: 128 },
        note: { type: ["string", "null"], maxLength: 2000 },
      },
      ["customerId", "items"],
    ),
    output: outputOf("寄样单草稿。", { shipment: { type: "object" } }),
  },
  "sampleShipment.updateDraft": {
    input: inputOf(
      "修改寄样单草稿的承运信息/备注，至少给一个字段。",
      {
        shipmentId: uuid,
        channel: { type: "string", enum: ["COURIER", "EXPRESS", "HAND_CARRY"] },
        carrier: { type: ["string", "null"], maxLength: 128 },
        trackingNumber: { type: ["string", "null"], maxLength: 128 },
        note: { type: ["string", "null"], maxLength: 2000 },
      },
      ["shipmentId"],
    ),
    output: outputOf("寄样单。", { shipment: { type: "object" } }),
  },
  "quote.confirm": {
    input: inputOf(
      "确认报价草稿（DRAFT → SENT）；终态动作需人工确认。",
      { quoteId: uuid, baseVersion: { type: "integer", minimum: 1 } },
      ["quoteId"],
    ),
    output: outputOf("报价确认回执。", {
      quoteId: uuid,
      status: { type: "string", enum: ["SENT"] },
      confirmedBy: text,
      confirmedAt: timestamp,
    }),
  },
  "sampleShipment.confirm": {
    input: inputOf("确认寄样单；终态动作需人工确认。", { shipmentId: uuid }, ["shipmentId"]),
    output: outputOf("寄样单。", { shipment: { type: "object" } }),
  },
  "quote.share.create": {
    input: inputOf(
      "创建报价分享链接；执行前需人工确认。",
      {
        quoteId: uuid,
        expiresInDays: { type: "integer", minimum: 1, maximum: 90 },
        requirePhoneTail: { type: "boolean" },
        allowPdf: { type: "boolean" },
        contactId: uuid,
      },
      ["quoteId"],
    ),
    output: outputOf("分享链接；明文 token 只出现一次。", {
      share: { type: "object" },
      token: text,
      url: { type: "string", format: "uri" },
    }),
  },
  "quote.share.revoke": {
    input: inputOf("撤销报价分享链接；执行前需人工确认。", { shareId: uuid }, ["shareId"]),
    output: outputOf("已撤销的分享。", { share: { type: "object" } }),
  },

  // 事项与工作台
  "item.list": {
    input: inputOf(
      "列出事项；可按归属、客户、样品与阶段过滤。",
      {
        filter: { type: "string", description: "如 mine / all" },
        customerId: uuid,
        sampleId: uuid,
        stage: { type: "string", maxLength: 64 },
        limit,
      },
      [],
      true,
    ),
    output: outputOf("事项列表。", {
      items: listOf("事项详情"),
      nextCursor: { type: ["string", "null"] },
      hasMore: { type: "boolean" },
    }),
  },
  "item.get": {
    input: inputOf("读取事项详情。", { itemId: uuid }, ["itemId"]),
    output: outputOf("事项详情。", { item: { type: "object" } }),
  },
  "item.timeline": {
    input: inputOf("读取事项时间线。", { itemId: uuid, limit }, ["itemId"]),
    output: listOf("事项事件"),
  },
  "workbench.summary": {
    input: inputOf("读取工作台摘要。", {}),
    output: outputOf("资源概览与我的事项。", {
      resources: { type: "object" },
      items: listOf("事项"),
    }),
  },
  "item.create": {
    input: inputOf("创建事项；缺必填项时内核对返回 NEEDS_INPUT。", {
      customerId: { type: ["string", "null"], format: "uuid" },
      sampleId: { type: ["string", "null"], format: "uuid" },
      quantity: { oneOf: [quantity, { type: "null" }] },
      currentStage: { type: ["string", "null"], maxLength: 64 },
      nextAction: { type: ["string", "null"], maxLength: 255 },
      sourceIntentId: { type: ["string", "null"], format: "uuid" },
    }),
    output: outputOf("创建结果。", {
      outcome: { type: "string", enum: ["CREATED", "CONTINUED", "NEEDS_INPUT"] },
      item: { oneOf: [{ type: "object" }, { type: "null" }] },
      missingFields: { type: "array", items: text },
      message: text,
    }),
  },
  "item.transition": {
    input: inputOf(
      "显式迁移事项状态；完成走 item.close。",
      { itemId: uuid, status: text, note: { type: ["string", "null"], maxLength: 500 } },
      ["itemId", "status"],
    ),
    output: outputOf("迁移后的事项。", { item: { type: "object" } }),
  },
  "item.close": {
    input: inputOf("完成事项；终态动作需人工确认。", { itemId: uuid }, ["itemId"]),
    output: outputOf("已完成的事项。", { item: { type: "object" } }),
  },

  // 订单与发货
  "order.list": {
    input: inputOf("列出订单。", { limit }),
    output: outputOf("订单列表。", { orders: listOf("订单") }),
  },
  "order.get": {
    input: inputOf("读取订单详情。", { orderId: uuid }, ["orderId"]),
    output: outputOf("订单详情。", { order: { type: "object" }, items: listOf("订单行") }),
  },
  "shipment.list": {
    input: inputOf("读取订单下的发货单。", { orderId: uuid }, ["orderId"]),
    output: listOf("发货单"),
  },
  "shipment.get": {
    input: inputOf("读取发货单。", { shipmentId: uuid }, ["shipmentId"]),
    output: outputOf("发货单。", { shipment: { type: "object" } }),
  },
  "box.list": {
    input: inputOf("读取发货单箱信息。", { shipmentId: uuid }, ["shipmentId"]),
    output: listOf("箱与箱内明细"),
  },
  "scan.list": {
    input: inputOf("读取发货扫码记录。", { shipmentId: uuid, limit }, ["shipmentId"]),
    output: listOf("扫码记录"),
  },
  "shipment.createDraft": {
    input: inputOf(
      "创建发货草稿。",
      {
        orderId: uuid,
        carrier: { type: ["string", "null"], maxLength: 128 },
        trackingNumber: { type: ["string", "null"], maxLength: 128 },
        address: { type: ["string", "null"], maxLength: 500 },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { orderItemId: uuid, quantity },
            required: ["orderItemId", "quantity"],
            additionalProperties: false,
          },
          minItems: 1,
        },
      },
      ["orderId", "items"],
    ),
    output: outputOf("发货单草稿。", { shipment: { type: "object" } }),
  },
  "shipment.addBox": {
    input: inputOf(
      "为发货单建箱；autoAssign 关闭时必须显式给每箱明细。",
      {
        shipmentId: uuid,
        count: { type: "integer", minimum: 1, maximum: 200 },
        autoAssign: { type: "boolean" },
        boxes: {
          type: "array",
          maxItems: 200,
          items: {
            type: "object",
            properties: {
              boxNo: { type: "string", minLength: 1, maxLength: 32 },
              grossWeightKg: { type: ["string", "null"], maxLength: 32 },
              size: { type: ["string", "null"], maxLength: 64 },
              items: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    shipmentItemId: uuid,
                    quantity: { type: "number", exclusiveMinimum: 0 },
                  },
                  required: ["shipmentItemId", "quantity"],
                  additionalProperties: false,
                },
              },
            },
            required: ["boxNo"],
            additionalProperties: false,
          },
        },
      },
      ["shipmentId", "count"],
    ),
    output: outputOf("建箱结果。", { boxes: listOf("箱") }),
  },
  "shipment.setAddress": {
    input: inputOf(
      "修改发货草稿的承运信息与地址，至少给一个字段。",
      {
        shipmentId: uuid,
        carrier: { type: ["string", "null"], maxLength: 128 },
        trackingNumber: { type: ["string", "null"], maxLength: 128 },
        address: { type: ["string", "null"], maxLength: 500 },
      },
      ["shipmentId"],
    ),
    output: outputOf("发货单。", { shipment: { type: "object" } }),
  },
  "shipment.confirm": {
    input: inputOf("确认发货；终态动作需人工确认。", { shipmentId: uuid }, ["shipmentId"]),
    output: outputOf("发货单。", { shipment: { type: "object" } }),
  },

  // 应收与回款
  "receivable.list": {
    input: inputOf("列出应收账款。", { limit }),
    output: outputOf("应收列表。", { receivables: listOf("应收") }),
  },
  "receivable.get": {
    input: inputOf("读取应收详情。", { receivableId: uuid }, ["receivableId"]),
    output: outputOf("应收详情。", { receivable: { type: "object" } }),
  },
  "payment.list": {
    input: inputOf("读取应收下的回款流水。", { receivableId: uuid }, ["receivableId"]),
    output: listOf("回款流水"),
  },
  "statement.preview": {
    input: inputOf("预览客户对账单。", { customerId: uuid, from: timestamp, to: timestamp }, [
      "customerId",
    ]),
    output: outputOf("对账单预览。", { statement: { type: "object" } }),
  },
  "customer.receivableBalance": {
    input: inputOf("读取客户应收余额（按币种）。", { customerId: uuid }, ["customerId"]),
    output: listOf("按币种的未收余额", money),
  },
  "statement.buildPreview": {
    input: inputOf("生成对账单草稿预览。", { customerId: uuid, from: timestamp, to: timestamp }, [
      "customerId",
    ]),
    output: outputOf("对账单预览。", { statement: { type: "object" } }),
  },
  "payment.record": {
    input: inputOf(
      "登记一笔回款；终态动作需人工确认，幂等键沿用确认卡。",
      {
        receivableId: uuid,
        amount: money,
        paidAt: timestamp,
        note: { type: ["string", "null"], maxLength: 255 },
        proofObjectKey: { type: ["string", "null"], maxLength: 512 },
        idempotencyKey: { type: "string", maxLength: 128 },
      },
      ["receivableId", "amount"],
    ),
    output: outputOf("回款回执。", { payment: { type: "object" }, receivable: { type: "object" } }),
  },

  // 打印
  "print.template.list": {
    input: inputOf("列出打印模板。", {}),
    output: listOf("模板与版本"),
  },
  "print.job.list": {
    input: inputOf("列出打印任务。", { limit }),
    output: outputOf("打印任务列表。", { jobs: listOf("打印任务") }),
  },
  "print.device.status": {
    input: inputOf("读取打印设备状态。", {}),
    output: listOf("设备与在线状态"),
  },
  "print.job.preview": {
    input: inputOf(
      "预览样品标签。",
      {
        sampleId: uuid,
        quoteId: uuid,
        lineIndex: { type: "integer", minimum: 0 },
        format: { type: "string", enum: ["HTML", "ZPL", "TSPL"] },
        copies: { type: "integer", minimum: 1, maximum: 5 },
        printerId: uuid,
      },
      ["sampleId"],
    ),
    output: outputOf("预览结果。", { preview: { type: "object" } }),
  },
  "print.job.create": {
    input: inputOf(
      "创建打印任务；有外部副作用，需人工确认。",
      {
        kind: {
          type: "string",
          enum: [
            "PICKING_LIST",
            "DELIVERY_NOTE",
            "PACKING_LIST",
            "BOX_LABEL",
            "SAMPLE_LABEL",
            "SHELF_LABEL",
            "TEST_LABEL",
          ],
        },
        shipmentId: uuid,
        boxId: uuid,
        orderId: uuid,
        quoteId: uuid,
        sampleId: uuid,
        lineIndex: { type: "integer", minimum: 0 },
        format: { type: "string", enum: ["HTML", "ZPL", "TSPL"] },
        copies: { type: "integer", minimum: 1, maximum: 50 },
        printerId: uuid,
        templateId: uuid,
        priority: { type: "integer", minimum: 0, maximum: 100 },
        reprintReason: { type: ["string", "null"] },
      },
      ["kind"],
    ),
    output: outputOf("打印任务。", { job: { type: "object" } }),
  },
  "print.template.publish": {
    input: inputOf(
      "发布模板版本；body 与 layout 二选一，终态动作需人工确认。",
      {
        templateId: uuid,
        body: { type: "string", minLength: 1, maxLength: 200000 },
        layout: { type: ["object", "null"], description: "结构化版式，传版式时忽略 body" },
        pageSize: { type: ["string", "null"], maxLength: 32 },
        changelog: { type: ["string", "null"], maxLength: 500 },
      },
      ["templateId"],
    ),
    output: outputOf("新发布的模板版本。", { version: { type: "object" } }),
  },

  // 资源与识别
  "resource.listDrafts": {
    input: inputOf("列出客户与样品草稿。", { limit }),
    output: outputOf("草稿列表。", {
      customers: listOf("客户草稿定位字段"),
      samples: listOf("样品草稿定位字段"),
    }),
  },
  "resource.fieldSources": {
    input: inputOf(
      "读取资源逐字段出处。",
      {
        resourceType: { type: "string", enum: ["customer", "contact", "sample"] },
        resourceId: uuid,
        resourceStatus: { type: "string", enum: ["DRAFT", "AVAILABLE", "ARCHIVED"] },
      },
      ["resourceType", "resourceId"],
    ),
    output: outputOf("字段出处。", { fields: listOf("字段与候选出处") }),
  },
  "reply.list": {
    input: inputOf("读取客户来信/回执。", { customerId: uuid, limit }, ["customerId"]),
    output: listOf("来信"),
  },
  "import.preview": {
    input: inputOf("预览导入批次；整批原子，返回逐行回执。", {
      customers: { type: "array", items: { type: "object" }, maxItems: 200 },
      samples: { type: "array", items: { type: "object" }, maxItems: 200 },
    }),
    output: outputOf("导入回执。", {
      committed: { type: "boolean" },
      receipts: listOf("逐行回执"),
      error: { type: ["object", "null"] },
    }),
  },
  "resource.proposeField": {
    input: inputOf(
      "为草稿资源提出字段候选，等待人工确认。",
      {
        resourceType: { type: "string", enum: ["customer", "contact", "sample"] },
        resourceId: uuid,
        fields: { type: "array", items: draftField, minItems: 1 },
      },
      ["resourceId", "fields"],
    ),
    output: outputOf("字段候选结果。", { fields: listOf("字段与候选出处") }),
  },
  "reply.ingest": {
    input: inputOf(
      "把一段客户来信/回执送入理解与任务通道。",
      {
        text: { type: "string", maxLength: 4000 },
        source: {
          type: "string",
          enum: ["today", "command-bar", "customer-360", "mobile-camera", "upload"],
        },
        clientRequestId: { type: "string", minLength: 8, maxLength: 128 },
        attachments: { type: "array", items: { type: "object" }, maxItems: 20 },
        context: { description: "客户/样品等上下文，原样交给理解与执行" },
      },
      ["source", "clientRequestId"],
    ),
    output: outputOf("来信回执与意图快照。", {
      inboundId: uuid,
      status: text,
      intent: { type: "object" },
    }),
  },
  "resource.confirmAvailable": {
    input: inputOf(
      "确认草稿资源可用；终态动作需人工确认。",
      {
        resourceType: { type: "string", enum: ["customer", "contact", "sample"] },
        resourceId: uuid,
        fields: { type: "array", items: resourceField },
      },
      ["resourceId", "fields"],
    ),
    output: outputOf("确认后的字段状态。", { fields: listOf("字段状态") }),
  },
  "import.commit": {
    input: inputOf("提交导入批次；整批原子，有外部副作用需人工确认。", {
      customers: { type: "array", items: { type: "object" }, maxItems: 200 },
      samples: { type: "array", items: { type: "object" }, maxItems: 200 },
    }),
    output: outputOf("导入回执。", {
      committed: { type: "boolean" },
      receipts: listOf("逐行回执"),
      error: { type: ["object", "null"] },
    }),
  },

  // 设置与成员
  "fieldOption.list": {
    input: inputOf("列出某字段的可选项。", { fieldKey: text }, ["fieldKey"]),
    output: outputOf("选项列表。", { options: listOf("选项与使用量") }),
  },
  "member.list": {
    input: inputOf("列出团队成员。", {}),
    output: listOf("成员与角色、数据范围"),
  },
  "audit.search": {
    input: inputOf("检索审计日志。", {
      from: timestamp,
      to: timestamp,
      actorId: text,
      actor: text,
      entityType: text,
      keyword: text,
      highRisk: { type: "boolean" },
      actions: { type: "array", items: text },
      limit,
    }),
    output: outputOf("审计条目。", {
      entries: listOf("审计日志"),
      nextCursor: { type: ["string", "null"] },
    }),
  },
  "settings.get": {
    input: inputOf("读取租户设置。", {}),
    output: outputOf("租户设置。", { tenant: { type: "object" } }),
  },
  "usage.credits": {
    input: inputOf("读取 AI 额度与用量。", {}),
    output: outputOf("额度状态。", {
      dailyUsed: { type: "integer", minimum: 0 },
      monthlyUsed: { type: "integer", minimum: 0 },
    }),
  },
  "fieldOption.create": {
    input: inputOf(
      "新增字段选项；需人工确认。",
      { fieldKey: text, label: { type: "string", minLength: 1, maxLength: 128 } },
      ["fieldKey", "label"],
    ),
    output: outputOf("新增的选项。", { option: { type: "object" } }),
  },
  "fieldOption.rename": {
    input: inputOf(
      "重命名字段选项；需人工确认。",
      { optionId: uuid, label: { type: "string", minLength: 1, maxLength: 128 } },
      ["optionId", "label"],
    ),
    output: outputOf("重命名后的选项。", { option: { type: "object" } }),
  },
  "fieldOption.disable": {
    input: inputOf("停用字段选项；需人工确认。", { optionId: uuid }, ["optionId"]),
    output: outputOf("停用后的选项。", { option: { type: "object" } }),
  },
  "fieldOption.restore": {
    input: inputOf("恢复字段选项；需人工确认。", { optionId: uuid }, ["optionId"]),
    output: outputOf("恢复后的选项。", { option: { type: "object" } }),
  },
  "fieldOption.reorder": {
    input: inputOf(
      "整组重排字段选项；需覆盖该字段全部选项。",
      { fieldKey: text, ids: { type: "array", items: uuid, minItems: 1 } },
      ["fieldKey", "ids"],
    ),
    output: outputOf("重排后的选项。", { options: listOf("选项") }),
  },
  "fieldOption.merge": {
    input: inputOf(
      "合并字段选项；需人工确认。",
      { sourceId: uuid, targetId: uuid, rewriteText: { type: "boolean" } },
      ["sourceId", "targetId"],
    ),
    output: outputOf("合并结果。", { affected: { type: "integer", minimum: 0 } }),
  },
  "codeRule.update": {
    input: inputOf(
      "修改业务编号规则；需人工确认。",
      {
        entityType: {
          type: "string",
          enum: ["customer", "sample", "quote", "order", "sample_shipment"],
        },
        template: { type: "string", minLength: 1, maxLength: 128 },
        presetKey: { type: ["string", "null"], maxLength: 64 },
        enabled: { type: "boolean" },
      },
      ["entityType", "template"],
    ),
    output: outputOf("编号规则。", { rule: { type: "object" } }),
  },
  "measureUnit.setDefault": {
    input: inputOf("设置租户默认计量单位，至少改一个。", {
      weight: { type: "string", enum: ["gsm", "oz", "kgm2"] },
      width: { type: "string", enum: ["cm", "in", "m"] },
    }),
    output: outputOf("默认单位。", {
      weight: { type: "string", enum: ["gsm", "oz", "kgm2"] },
      width: { type: "string", enum: ["cm", "in", "m"] },
    }),
  },
  "settings.updateSalesContact": {
    input: inputOf(
      "更新报价分享页名片；需人工确认。",
      { name: { type: "string", maxLength: 255 }, phone: { type: "string", maxLength: 64 } },
      ["name", "phone"],
    ),
    output: outputOf("业务员联系方式。", {
      name: { type: "string", maxLength: 255 },
      phone: { type: "string", maxLength: 64 },
    }),
  },
  "member.invite": {
    input: inputOf(
      "邀请成员；终态动作需人工确认，角色不能是 OWNER。",
      {
        email: { type: "string", format: "email" },
        name: { type: "string", maxLength: 255 },
        role: {
          type: "string",
          enum: ["MANAGER", "SALES", "MERCHANDISER", "SAMPLE_ADMIN", "FINANCE", "VIEWER"],
        },
        channel: { type: "string", enum: ["email", "sms"] },
        phone: { type: "string", maxLength: 20 },
      },
      ["email"],
    ),
    output: outputOf("邀请与成员。", {
      membership: { type: "object" },
      invite: { type: "object" },
    }),
  },
  "member.updateRole": {
    input: inputOf(
      "修改成员角色；终态动作需人工确认。",
      {
        membershipId: uuid,
        role: {
          type: "string",
          enum: ["MANAGER", "SALES", "MERCHANDISER", "SAMPLE_ADMIN", "FINANCE", "VIEWER"],
        },
      },
      ["membershipId", "role"],
    ),
    output: outputOf("成员。", { membership: { type: "object" } }),
  },
  "member.updateDataScope": {
    input: inputOf(
      "修改成员数据范围；终态动作需人工确认。",
      { membershipId: uuid, dataScope: { type: "string", enum: ["ALL", "TEAM", "OWN"] } },
      ["membershipId", "dataScope"],
    ),
    output: outputOf("成员。", { membership: { type: "object" } }),
  },
  "member.disable": {
    input: inputOf("停用成员；终态动作需人工确认。", { membershipId: uuid }, ["membershipId"]),
    output: outputOf("成员。", { membership: { type: "object" } }),
  },
};

export const TOOL_IO_SCHEMA_KEYS = Object.keys(TOOL_IO_SCHEMAS);
