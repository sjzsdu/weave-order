import QRCode from "qrcode";
import type {
  PrintDocumentKind,
  PrintStaticPreview,
  PrintTemplateFormat,
  PrintTemplateLayout,
  PrintTemplateScope,
} from "@weave-order/schema";
import { PrintStaticPreview as PrintStaticPreviewSchema } from "@weave-order/schema";
import type { TemplateValues } from "./template-engine";
import { buildLabelPreview } from "./template-layout";

/**
 * 只读解析结果：系统模板（来自代码）或租户模板（来自库 active 版本）。
 * 不暴露草稿、不允许写，专供「查看版式」。
 */
export interface ResolvedReadOnlyTemplate {
  templateId: string;
  name: string;
  kind: PrintDocumentKind;
  scope: PrintTemplateScope;
  format: PrintTemplateFormat;
  pageSize: string | null;
  isSystem: boolean;
  body: string;
  layout: PrintTemplateLayout | null;
}

/**
 * 静态预览用占位标量：让标签图元上的文字可读（系统模板预览没有真实业务数据）。
 * HTML 模板不在这里渲染——直接把含 {{占位}} 的正文交给前端沙箱，所见即模板本身。
 */
const PLACEHOLDER_SCALARS: Record<string, string> = {
  "tenant.name": "公司名称示例",
  "tenant.brand": "品牌示例",
  "customer.name": "客户名称示例",
  "order.no": "ORD-2026-0001",
  "shipment.no": "SHP-2026-0001",
  "box.no": "BOX-001",
  "box.seq": "1",
  "box.qty": "100",
  "shipment.boxCount": "10",
  "box.grossWeight": "12.5 kg",
  "shipment.address": "收货地址示例（省市区详细地址）",
  "sample.code": "SAMPLE-001",
  "sample.name": "样品名称示例",
  "sample.composition": "100% 棉",
  "sample.weight": "220 g/m²",
  "sample.category": "面料",
  "salesperson.name": "业务员姓名",
  "salesperson.phone": "138-0000-0000",
  "meta.printedAt": "2026-11-29 10:00",
  "meta.operator": "操作人",
  "card.qr": "https://example.com/preview",
  "box.qr": "https://example.com/preview",
};

async function placeholderQrDataUrl(kind: PrintDocumentKind): Promise<string> {
  const payload = kind === "SAMPLE_LABEL" ? "样卡版式预览" : "标签版式预览";
  try {
    return await QRCode.toDataURL(payload, { margin: 1, width: 260 });
  } catch {
    return "";
  }
}

/**
 * 构建只读静态预览：
 * - HTML → 原样返回模板正文（前端进沙箱 iframe，占位符可见，不执行脚本）。
 * - ZPL/TSPL → 用占位数据算出图元（前端画到画布）+ 原始指令文本。
 *
 * 注意 body 来自服务端但仍是模板，按不可信内容处理：前端渲染 HTML 时必须禁脚本。
 */
export async function buildStaticPreview(
  resolved: ResolvedReadOnlyTemplate,
): Promise<PrintStaticPreview> {
  const base = {
    templateId: resolved.templateId,
    kind: resolved.kind,
    name: resolved.name,
    scope: resolved.scope,
    format: resolved.format,
    pageSize: resolved.pageSize,
    isSystem: resolved.isSystem,
  };

  if (resolved.format === "HTML") {
    return PrintStaticPreviewSchema.parse({
      ...base,
      html: resolved.body,
      text: null,
      labelPreview: null,
    });
  }

  const values: TemplateValues = { scalars: { ...PLACEHOLDER_SCALARS }, loops: {} };
  const qrImage = await placeholderQrDataUrl(resolved.kind);
  const labelPreview = buildLabelPreview({
    layout: resolved.layout,
    isSystem: resolved.isSystem,
    format: resolved.format,
    values,
    pageSize: resolved.pageSize,
    kind: resolved.kind,
    qrImage,
  });

  return PrintStaticPreviewSchema.parse({
    ...base,
    html: null,
    text: resolved.body,
    labelPreview: labelPreview ?? null,
  });
}
