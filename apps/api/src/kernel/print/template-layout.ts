import { PRINT_DOCUMENT_VARIABLES } from "@weave-order/schema";
import type {
  PrintDocumentKind,
  PrintLabelPreview,
  PrintTemplateFormat,
  PrintTemplateLayout,
} from "@weave-order/schema";
import { PrintError, renderTemplate } from "./template-engine";
import type { TemplateValues } from "./template-engine";

/**
 * 版式编译（P0c）。
 *
 * 编辑器只产出「一行一个字段」的结构化版式，真正落库的仍然是模板正文：
 * 这里把版式编译成 HTML / ZPL / TSPL，再交给已有的模板引擎与打印流水线。
 * 因此可视化编辑不会绕开白名单——编译结果还会再过一遍 `analyzeTemplate`。
 */

/** 二维码图片字段只能出现在 qr 块里；当成文字打印没有意义，也容易被误当正文。 */
const QR_ONLY_FIELDS = new Set(["card.qrImage", "box.qr", "card.qr"]);

/** 默认样卡版式（A4）：与系统内置 A4 样卡对应，用户从这份开始改。 */
export const DEFAULT_SAMPLE_CARD_LAYOUT: PrintTemplateLayout = {
  version: 1,
  blocks: [
    { field: "tenant.brand", label: null, visible: true, fontSize: 16, bold: true },
    { field: "sample.code", label: null, visible: true, fontSize: 26, bold: true },
    { field: "sample.name", label: null, visible: true, fontSize: 18, bold: false },
    { field: "sample.composition", label: "成分", visible: true, fontSize: 12, bold: false },
    { field: "sample.weight", label: "克重", visible: true, fontSize: 12, bold: false },
    { field: "sample.category", label: "品类", visible: true, fontSize: 12, bold: false },
    { field: "salesperson.name", label: "业务员", visible: true, fontSize: 14, bold: false },
    { field: "salesperson.phone", label: null, visible: true, fontSize: 14, bold: false },
    { field: "meta.printedAt", label: "打印时间", visible: true, fontSize: 10, bold: false },
  ],
  qr: { visible: true, position: "RIGHT", sizeMm: 30 },
};

/**
 * 默认样卡版式（80×50mm 标签）：纸上只能放六七行，因此默认就去掉品类与打印时间。
 * 版式是按毫米算的，A4 和热敏标签共用一套字号必然撑爆 400 点高度。
 */
export const DEFAULT_SAMPLE_CARD_LABEL_LAYOUT: PrintTemplateLayout = {
  version: 1,
  blocks: [
    { field: "tenant.brand", label: null, visible: true, fontSize: 9, bold: true },
    { field: "sample.code", label: null, visible: true, fontSize: 14, bold: true },
    { field: "sample.name", label: null, visible: true, fontSize: 10, bold: false },
    { field: "sample.composition", label: "成分", visible: true, fontSize: 8, bold: false },
    { field: "sample.weight", label: "克重", visible: true, fontSize: 8, bold: false },
    { field: "salesperson.name", label: "业务员", visible: true, fontSize: 8, bold: false },
    { field: "salesperson.phone", label: null, visible: true, fontSize: 8, bold: false },
  ],
  qr: { visible: true, position: "RIGHT", sizeMm: 26 },
};

/** 按版面取默认版式。 */
export function defaultLayoutFor(format: PrintTemplateFormat): PrintTemplateLayout {
  return format === "HTML" ? DEFAULT_SAMPLE_CARD_LAYOUT : DEFAULT_SAMPLE_CARD_LABEL_LAYOUT;
}

/** 可视化编辑器当前支持的单据类型：样卡（P0c 的范围，其它单据继续走文本模板）。 */
export const LAYOUT_EDITABLE_KINDS: PrintDocumentKind[] = ["SAMPLE_LABEL"];

export function isLayoutEditable(kind: PrintDocumentKind): boolean {
  return LAYOUT_EDITABLE_KINDS.includes(kind);
}

/**
 * 白名单校验：字段必须属于该单据类型，且二维码字段不能当文字行。
 * 同一字段不能出现两次：卡面重复印同一个值是编辑错误，发布时直接拦下。
 * 不可见行不参与查重（隐藏掉等于没印），但仍要过白名单。
 */
export function assertLayoutAllowed(layout: PrintTemplateLayout, kind: PrintDocumentKind): void {
  const allowed = new Set<string>(PRINT_DOCUMENT_VARIABLES[kind]);
  const seen = new Set<string>();
  for (const block of layout.blocks) {
    if (!allowed.has(block.field)) {
      throw new PrintError(
        "PRINT_TEMPLATE_UNKNOWN_VARIABLE",
        `版式里引用了该单据不支持的字段：${block.field}`,
        { variable: block.field, kind },
      );
    }
    if (QR_ONLY_FIELDS.has(block.field)) {
      throw new PrintError(
        "PRINT_TEMPLATE_UNKNOWN_VARIABLE",
        `二维码字段不能当文字行：${block.field}，请用「二维码」区块`,
        { variable: block.field, kind },
      );
    }
    if (block.visible) {
      if (seen.has(block.field)) {
        throw new PrintError(
          "PRINT_LAYOUT_DUPLICATE_FIELD",
          `版式里字段重复：${block.field} 已添加过，同一字段不能在卡面印两次`,
          { field: block.field, kind },
        );
      }
      seen.add(block.field);
    }
  }
}

/**
 * 标签指令里的静态文字不能带指令/分隔字符，否则一个标签名就能改写指令结构。
 * ZPL 用 `^`/`~` 起新指令；TSPL 的 TEXT 参数以逗号分隔、以引号包裹字符串，
 * 因此 `"` 与 `,` 都能提前闭合字符串。
 *
 * 同一份版式会同时编译出 HTML / ZPL / TSPL 三种正文，行标签只有一份字符串，
 * 所以这里按最严格的机型（TSPL）统一清洗：ZPL 也一并去掉逗号。
 * 想按机型分开清洗，就得把行标签变成 format 的函数，代价是三种正文的标签文字可能不一致。
 */
function sanitizeStaticText(value: string): string {
  // 两机型共用：换行/制表符会把一条指令拆成两条；`^`/`~` 会起新 ZPL 指令。
  const base = value.replace(/[\r\n\t]+/g, " ").replace(/\^|~/g, " ");
  // TSPL 最严格：引号与逗号是参数语法，直接去掉；反斜杠不做转义猜测。ZPL 也沿用。
  return base
    .replace(/["\\,]/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

interface PlannedLine {
  /** 已去掉指令字符的前缀（如「成分 」）；值由模板引擎按变量替换。 */
  label: string;
  field: string;
  /** 标签格式使用的点阵字号（203dpi）。 */
  dots: number;
  fontSize: number;
  bold: boolean;
  /** 该行要送进模板引擎渲染的完整串（可能含多个变量，供系统版式转录）。 */
  template: string;
}

function plannedLines(layout: PrintTemplateLayout): PlannedLine[] {
  return layout.blocks
    .filter((block) => block.visible)
    .map((block) => {
      const label = block.label ? `${sanitizeStaticText(block.label)} ` : "";
      return {
        label,
        field: block.field,
        // 1pt ≈ 2 点（203dpi 下 1pt = 2.82 点，取 2 让默认字号落在标签可读区间）。
        dots: Math.max(12, Math.min(72, Math.round(block.fontSize * 2))),
        fontSize: block.fontSize,
        bold: block.bold,
        template: `${label}{{${block.field}}}`,
      };
    });
}

/** 203dpi ≈ 8 点/mm；版面声明（pageSize，如 "100x100"）据此换算成画布点数。 */
const DOTS_PER_MM = 8;
const LABEL_MARGIN = 20;
/** 默认画布 = 80×50mm（样卡标签），保持历史行为：未声明版面时回落到它。 */
const DEFAULT_LABEL_CANVAS = { widthMm: 80, heightMm: 50, width: 640, height: 400 };

export interface LabelCanvas {
  width: number;
  height: number;
  widthMm: number;
  heightMm: number;
  /** 左侧 20 点起排，右侧再留 10 点安全边：热敏机轻微偏移不会把字切在纸边。 */
  printableWidth: number;
}

/** "100x100" / "80x50" / "100x60" → 点数；解析失败回落到 80×50。 */
export function labelCanvasFromPageSize(
  pageSize: string | null | undefined,
): { width: number; height: number; widthMm: number; heightMm: number } {
  const match = /^(\d+)\s*[x×]\s*(\d+)\s*$/i.exec((pageSize ?? "").trim());
  if (!match) return { ...DEFAULT_LABEL_CANVAS };
  const widthMm = Math.max(1, Number(match[1]));
  const heightMm = Math.max(1, Number(match[2]));
  return {
    widthMm,
    heightMm,
    width: widthMm * DOTS_PER_MM,
    height: heightMm * DOTS_PER_MM,
  };
}

function makeLabelCanvas(pageSize?: string | null): LabelCanvas {
  const dims = labelCanvasFromPageSize(pageSize);
  return { ...dims, printableWidth: dims.width - LABEL_MARGIN - 10 };
}

/**
 * 按「最坏载荷 ≈ Version 12（65 模块）」估算 QR 的模块数。
 * 载荷是公开页地址，长度受 32 字节样品编号 token 限制，不会无限增长；
 * 预留 65 模块后，二维码的物理尺寸接近用户设置的 sizeMm。
 */
const QR_MODULES = 65;

function qrMagnification(sizeMm: number): number {
  return Math.max(1, Math.min(10, Math.round((sizeMm * DOTS_PER_MM) / QR_MODULES)));
}

function qrSquareDots(sizeMm: number): number {
  return QR_MODULES * qrMagnification(sizeMm);
}

/**
 * 二维码横向位置：左右贴边各留安全边，上下位置居中。
 * 旧实现无论 LEFT/RIGHT/TOP/BOTTOM 都用固定 380 点，大尺寸二维码会被切掉右侧。
 */
function qrLeft(
  position: PrintTemplateLayout["qr"]["position"],
  qrDots: number,
  canvas: LabelCanvas,
): number {
  if (position === "LEFT") return LABEL_MARGIN;
  if (position === "RIGHT") return canvas.width - LABEL_MARGIN - qrDots;
  return Math.round((canvas.width - qrDots) / 2);
}

function assertQrFits(sizeMm: number, canvas: LabelCanvas): void {
  const dots = qrSquareDots(sizeMm);
  if (dots > canvas.printableWidth) {
    throw new PrintError(
      "PRINT_LAYOUT_OVERFLOW",
      `二维码尺寸超出 ${canvas.widthMm}×${canvas.heightMm} 标签：${sizeMm}mm 约 ${dots} 点 > 可用 ${canvas.printableWidth} 点`,
      { sizeMm, width: dots, limit: canvas.printableWidth, canvas: `${canvas.widthMm}x${canvas.heightMm}` },
    );
  }
}

/**
 * 估算一行文字的物理宽度（点）：ASCII 约 0.6 字宽，中文/全角约 1 字宽。
 * 不是精确排版，只用来在发布前拦住「小标签 + 大字号」这类必然出界的版式。
 */
function estimateTextDots(text: string, dots: number): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    width += code >= 0x20 && code <= 0x7e ? dots * 0.6 : dots;
  }
  return width;
}

/**
 * 标签是固定画布：纵向溢出已由画布高度兜住，横向此前没人管。
 * 发布阶段只能确定「行标签」的宽度（业务值要到打印时才知道），
 * 因此这里先拦住写得太长的静态标签；业务值的宽度由 `assertSampleCardDataFits`
 * 在渲染前按真实数据校验。
 */
function assertLinesFit(lines: PlannedLine[], canvas: LabelCanvas): void {
  for (const line of lines) {
    const width = estimateTextDots(line.label, line.dots);
    if (width > canvas.printableWidth) {
      throw new PrintError(
        "PRINT_LAYOUT_OVERFLOW",
        `版式横向超出 ${canvas.widthMm}×${canvas.heightMm} 标签：字段 ${line.field} 的行标签约 ${Math.round(width)} 点 > 可用 ${canvas.printableWidth} 点（缩短标签或调小字号）`,
        { field: line.field, width: Math.round(width), limit: canvas.printableWidth },
      );
    }
  }
}

/** 二维码在左右两侧时，正文只能用到剩下的那一栏。 */
function textBox(layout: PrintTemplateLayout, canvas: LabelCanvas): { x: number; width: number } {
  if (!layout.qr.visible) return { x: LABEL_MARGIN, width: canvas.printableWidth };
  const qrDots = qrSquareDots(layout.qr.sizeMm);
  const qrX = qrLeft(layout.qr.position, qrDots, canvas);
  if (layout.qr.position === "LEFT") {
    return { x: LABEL_MARGIN + qrDots + 8, width: canvas.printableWidth - qrDots - 8 };
  }
  if (layout.qr.position === "RIGHT") {
    return { x: LABEL_MARGIN, width: qrX - 8 - LABEL_MARGIN };
  }
  return { x: LABEL_MARGIN, width: canvas.printableWidth };
}

/**
 * 用真实数据校验标签版式。
 *
 * 发布时的宽度校验只能按字段上限估算；真正打印时才知道值有多长。
 * 二维码贴在左右两侧时，正文与二维码共用同一片纸宽——值太长会压到二维码上，
 * 扫码可能因此失败。这里在渲染前按实际值拦一次，给出可执行的修复建议。
 */
export function assertSampleCardDataFits(
  layout: PrintTemplateLayout,
  values: TemplateValues,
  pageSize?: string | null,
): void {
  const canvas = makeLabelCanvas(pageSize);
  const box = textBox(layout, canvas);
  for (const line of plannedLines(layout)) {
    const value = values.scalars[line.field];
    if (value === null || value === undefined) continue;
    const width = estimateTextDots(`${line.label}${String(value)}`, line.dots);
    if (width <= box.width) continue;
    throw new PrintError(
      "PRINT_LAYOUT_OVERFLOW",
      `标签放不下：${line.field} 与其他内容需要约 ${Math.round(width)} 点，可用 ${Math.round(box.width)} 点（缩短内容、调小字号，或把二维码移到上下）`,
      { field: line.field, width: Math.round(width), limit: Math.round(box.width) },
    );
  }
}

function compileHtml(layout: PrintTemplateLayout, kind: PrintDocumentKind): string {
  const mainRows = plannedLines(layout)
    .map((line) => {
      const size = `font-size:${line.fontSize}pt;`;
      const weight = line.bold ? "font-weight:700;" : "";
      if (line.label) {
        return `      <tr><th style="${size}${weight}">${line.label.trim()}</th><td style="${size}${weight}">{{${line.field}}}</td></tr>`;
      }
      return `      <tr><td colspan="2" style="${size}${weight}">{{${line.field}}}</td></tr>`;
    })
    .join("\n");

  const qrField = kind === "SAMPLE_LABEL" ? "card.qrImage" : "box.qr";
  const qrBlock = layout.qr.visible
    ? `      <div class="qr"><img src="{{${qrField}}}" alt="二维码" style="width:${layout.qr.sizeMm}mm;height:${layout.qr.sizeMm}mm"><div class="hint">扫码查看</div></div>`
    : "";
  const qrFirst = layout.qr.position === "TOP" || layout.qr.position === "LEFT";
  const qrInline = layout.qr.position === "LEFT" || layout.qr.position === "RIGHT";

  const body = qrInline
    ? `    <div class="split${qrFirst ? " reverse" : ""}">
      <div class="main">
        <table>
${mainRows}
        </table>
      </div>
${qrBlock}
    </div>`
    : `    <div class="stack">
${qrFirst ? qrBlock : ""}
      <table>
${mainRows}
      </table>
${qrFirst ? "" : qrBlock}
    </div>`;

  return `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 12mm; }
  body { margin: 0; font-family: "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif; color: #111827; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; width: 26mm; color: #6b7280; font-weight: 500; padding: 1.6mm 0; border-bottom: 1px dotted #d7dbe1; vertical-align: top; white-space: nowrap; }
  td { padding: 1.6mm 0; border-bottom: 1px dotted #d7dbe1; vertical-align: top; }
  .split { display: flex; gap: 8mm; align-items: flex-start; }
  .split.reverse { flex-direction: row-reverse; }
  .main { flex: 1; min-width: 0; }
  .qr { text-align: center; }
  .qr img { display: block; }
  .hint { font-size: 8pt; color: #9ca3af; margin-top: 1mm; }
  </style></head><body>
${body}
</body></html>`;
}

interface PlannedText extends PlannedLine {
  type: "text";
  x: number;
  y: number;
}

interface PlannedRect {
  type: "rect";
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlannedQr {
  type: "qr";
  x: number;
  y: number;
  size: number;
  magnification: number;
}

type LabelPlanItem = PlannedText | PlannedRect | PlannedQr;

interface LabelLayoutPlan {
  items: LabelPlanItem[];
}

/** ZPL 与 TSPL 共用坐标、字号、行距和二维码位置，避免两种指令排版漂移。 */
function planLabelLayout(layout: PrintTemplateLayout, canvas: LabelCanvas): LabelLayoutPlan {
  const lines = plannedLines(layout);
  assertLinesFit(lines, canvas);
  assertQrFits(layout.qr.sizeMm, canvas);
  const position = layout.qr.position;
  const qrInline = position === "LEFT" || position === "RIGHT";
  const qrSize = qrSquareDots(layout.qr.sizeMm);
  const qrX = qrLeft(position, qrSize, canvas);
  const textX = textBox(layout, canvas).x;
  const items: LabelPlanItem[] = [];
  let y = LABEL_MARGIN;
  let qrBottom = 0;

  const addQr = (top: number) => {
    qrBottom = Math.max(qrBottom, top + qrSize);
    items.push({
      type: "qr",
      x: qrX,
      y: top,
      size: qrSize,
      magnification: qrMagnification(layout.qr.sizeMm),
    });
  };

  if (layout.qr.visible && (qrInline || position === "TOP")) {
    addQr(LABEL_MARGIN);
    if (!qrInline) y = qrBottom + 8;
  }
  for (const line of lines) {
    items.push({ ...line, type: "text", x: textX, y });
    y += line.dots + 8;
  }
  if (layout.qr.visible && position === "BOTTOM") addQr(y);
  const used = Math.max(y, qrBottom);
  if (used > canvas.height) {
    throw new PrintError(
      "PRINT_LAYOUT_OVERFLOW",
      `版式超出 ${canvas.widthMm}×${canvas.heightMm} 标签（需要 ${used} 点 > ${canvas.height} 点）：隐藏几行或调小字号`,
      { height: used, limit: canvas.height },
    );
  }
  return { items };
}

function compileZpl(layout: PrintTemplateLayout, canvas: LabelCanvas): string {
  const plan = planLabelLayout(layout, canvas);
  const commands: string[] = ["^XA", `^PW${canvas.width}`, `^LL${canvas.height}`, "^CI28"];
  for (const item of plan.items) {
    if (item.type === "text") {
      commands.push(
        `^FO${item.x},${item.y}^A0N,${item.dots},${item.dots}^FD${item.template}^FS`,
      );
    } else if (item.type === "qr") {
      commands.push(`^FO${item.x},${item.y}^BQN,2,${item.magnification}^FDMA,{{card.qr}}^FS`);
    }
  }
  commands.push("^XZ");
  return commands.join("\n");
}

function tsplFont(dots: number): string {
  if (dots >= 24) return "TSS24.BF2";
  if (dots >= 16) return "TSS16.BF2";
  return "TSS12.BF2";
}

function compileTspl(layout: PrintTemplateLayout, canvas: LabelCanvas): string {
  const plan = planLabelLayout(layout, canvas);
  const commands: string[] = [
    `SIZE ${canvas.widthMm} mm,${canvas.heightMm} mm`,
    "GAP 2 mm,0 mm",
    "DIRECTION 1",
    "CLS",
  ];
  for (const item of plan.items) {
    if (item.type === "text") {
      commands.push(
        `TEXT ${item.x},${item.y},"${tsplFont(item.dots)}",0,1,1,"${item.template}"`,
      );
    } else if (item.type === "qr") {
      commands.push(`QRCODE ${item.x},${item.y},L,${item.magnification},A,0,"{{card.qr}}"`);
    }
  }
  commands.push("PRINT 1,1");
  return commands.join("\n");
}

/** 系统内置样卡标签没有 layout；图元仍严格对应 templates.ts 中的固定指令。 */
function systemSampleCardLabelPlan(format: "ZPL" | "TSPL"): LabelLayoutPlan {
  const zpl = format === "ZPL";
  const text = (field: string, x: number, y: number, dots: number): PlannedText => ({
    type: "text",
    field,
    label: "",
    template: `{{${field}}}`,
    x,
    y,
    dots,
    fontSize: dots,
    bold: false,
  });
  return {
    items: [
      text("tenant.brand", zpl ? 24 : 20, zpl ? 12 : 8, zpl ? 26 : 16),
      { type: "rect", x: zpl ? 24 : 20, y: zpl ? 44 : 36, width: zpl ? 592 : 580, height: 2 },
      text("sample.code", zpl ? 24 : 20, zpl ? 52 : 44, zpl ? 30 : 24),
      text("sample.name", zpl ? 24 : 20, zpl ? 88 : 78, zpl ? 20 : 16),
      text("sample.composition", zpl ? 24 : 20, zpl ? 112 : 102, 16),
      text("sample.weight", zpl ? 24 : 20, zpl ? 132 : 126, 16),
      // 内置指令为 5 点/模块；紧凑样卡 token 的二维码不超过 37 模块。
      { type: "qr", x: zpl ? 24 : 20, y: 150, size: 185, magnification: 5 },
      text("salesperson.name", 320, zpl ? 176 : 168, zpl ? 20 : 16),
      text("salesperson.phone", 320, zpl ? 206 : 196, zpl ? 20 : 16),
      text("meta.printedAt", 320, zpl ? 240 : 230, 16),
    ],
  };
}

/**
 * 系统箱唛（100×100）图元：坐标转录自 templates.ts 的 BOX_LABEL_ZPL。
 * 与实际出纸指令同一坐标系，预览所见即纸上所得（仅占位数据不同）。
 */
function systemBoxLabelPlan(): LabelLayoutPlan {
  const text = (template: string, x: number, y: number, dots: number): PlannedText => ({
    type: "text",
    field: "",
    label: "",
    template,
    x,
    y,
    dots,
    fontSize: dots,
    bold: false,
  });
  return {
    items: [
      text("{{tenant.name}}", 40, 36, 44),
      { type: "rect", x: 40, y: 96, width: 732, height: 2 },
      text("{{customer.name}}", 40, 124, 32),
      text("{{order.no}}  {{box.no}}", 40, 172, 34),
      text("PKG {{box.seq}} / {{shipment.boxCount}}   QTY {{box.qty}}", 40, 220, 26),
      // 8 点/模块 × 65 模块 ≈ 520 点；100×100 画布放得下。
      { type: "qr", x: 40, y: 262, size: 520, magnification: 8 },
      text("{{meta.printedAt}}  {{meta.operator}}", 40, 700, 22),
      text("{{shipment.address}}", 40, 736, 20),
    ],
  };
}

/** 系统测试标签（100×60）图元：坐标转录自 templates.ts 的 TEST_LABEL_ZPL。 */
function systemTestLabelPlan(): LabelLayoutPlan {
  const text = (template: string, x: number, y: number, dots: number): PlannedText => ({
    type: "text",
    field: "",
    label: "",
    template,
    x,
    y,
    dots,
    fontSize: dots,
    bold: false,
  });
  return {
    items: [
      text("{{tenant.name}} 测试标签", 40, 40, 42),
      text("{{box.no}} / seq {{box.seq}}", 40, 110, 28),
      { type: "qr", x: 40, y: 160, size: 455, magnification: 7 },
      text("{{meta.printedAt}} {{meta.operator}}", 40, 340, 22),
    ],
  };
}

function systemLabelPlan(kind: PrintDocumentKind, format: "ZPL" | "TSPL"): LabelLayoutPlan {
  if (kind === "BOX_LABEL") return systemBoxLabelPlan();
  if (kind === "TEST_LABEL") return systemTestLabelPlan();
  return systemSampleCardLabelPlan(format);
}

function labelPreviewFromPlan(
  plan: LabelLayoutPlan,
  values: TemplateValues,
  options: {
    kind: PrintDocumentKind;
    format: "ZPL" | "TSPL";
    canvas: LabelCanvas;
    /** 二维码图片 data URL；缺省时回落样卡的 card.qrImage。 */
    qrImage?: string;
  },
): PrintLabelPreview {
  const qrImage = options.qrImage ?? String(values.scalars["card.qrImage"] ?? "");
  return {
    width: options.canvas.width,
    height: options.canvas.height,
    elements: plan.items.map((item) => {
      if (item.type === "rect") {
        return {
          type: "rect",
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
        };
      }
      if (item.type === "qr") {
        return { type: "qr", x: item.x, y: item.y, size: item.size, dataUrl: qrImage };
      }
      return {
        type: "text",
        x: item.x,
        y: item.y,
        text: renderTemplate(item.template, options.kind, values, {
          format: options.format,
          allowMissing: true,
        }),
        fontSize: item.dots,
        bold: item.bold,
      };
    }),
  };
}

/** 只为有确定布局的标签生成图元；HTML/A4 与手写文本模板不做坐标猜测。 */
export function buildLabelPreview(input: {
  layout?: PrintTemplateLayout | null;
  isSystem: boolean;
  format: PrintTemplateFormat;
  values: TemplateValues;
  /** 真实版面（如 "100x100"）；缺省按 80×50 算，保持历史行为。 */
  pageSize?: string | null;
  /** 系统版式按 kind 选图元计划；缺省按样卡。 */
  kind?: PrintDocumentKind;
  /** 二维码图片 data URL（箱唛/测试标签的静态预览用占位图）。 */
  qrImage?: string;
}): PrintLabelPreview | null {
  if (input.format === "HTML") return null;
  const canvas = makeLabelCanvas(input.pageSize);
  const kind = input.kind ?? "SAMPLE_LABEL";
  const format = input.format as "ZPL" | "TSPL";
  const plan = input.layout
    ? planLabelLayout(input.layout, canvas)
    : input.isSystem
      ? systemLabelPlan(kind, format)
      : null;
  if (!plan) return null;
  return labelPreviewFromPlan(plan, input.values, {
    kind,
    format,
    canvas,
    qrImage: input.qrImage,
  });
}

export interface CompiledLayout {
  body: string;
  pageSize: string;
}

/** 版式 → 模板正文。字段合法性在这里先挡一次，编译结果随后还会过白名单解析。 */
export function compileLayout(
  layout: PrintTemplateLayout,
  kind: PrintDocumentKind,
  format: PrintTemplateFormat,
  pageSize?: string | null,
): CompiledLayout {
  assertLayoutAllowed(layout, kind);
  if (format === "HTML") return { body: compileHtml(layout, kind), pageSize: "A4" };
  const canvas = makeLabelCanvas(pageSize);
  if (format === "ZPL") {
    return { body: compileZpl(layout, canvas), pageSize: `${canvas.widthMm}x${canvas.heightMm}` };
  }
  return { body: compileTspl(layout, canvas), pageSize: `${canvas.widthMm}x${canvas.heightMm}` };
}
