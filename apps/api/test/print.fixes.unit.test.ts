import { describe, expect, it } from "vitest";
import type { PrintTemplateLayout } from "@weave-order/schema";
import { renderTemplate } from "../src/kernel/print/template-engine";
import type { TemplateValues } from "../src/kernel/print/template-engine";
import {
  assertSampleCardPrintable,
  prepareSampleCardPreviewValues,
} from "../src/kernel/print/sample-card";
import {
  buildLabelPreview,
  compileLayout,
  labelCanvasFromPageSize,
} from "../src/kernel/print/template-layout";

/**
 * 本批次修复的纯函数回归测试（不依赖数据库）：
 *   P0-2 预览降级渲染      — prepareSampleCardPreviewValues
 *   P0-3 发布前置校验      — compileLayout 拒绝非法/溢出版式
 *   P1-4 重复字段拒绝      — assertLayoutAllowed（经 compileLayout）
 *   P1-5 画布按版面走      — labelCanvasFromPageSize / compileLayout / buildLabelPreview
 *   P0-1 系统标签图元      — buildLabelPreview 系统箱唛/测试标签
 */

function layoutWith(blocks: PrintTemplateLayout["blocks"], qrSizeMm = 30): PrintTemplateLayout {
  return { version: 1, blocks, qr: { visible: true, position: "RIGHT", sizeMm: qrSizeMm } };
}

describe("P1-4 重复字段：编译期拒绝", () => {
  it("同一字段出现两次（可见）抛 PRINT_LAYOUT_DUPLICATE_FIELD", () => {
    const layout = layoutWith([
      { field: "sample.code", label: null, visible: true, fontSize: 12, bold: true },
      { field: "sample.code", label: "编号", visible: true, fontSize: 12, bold: false },
    ]);
    expect(() => compileLayout(layout, "SAMPLE_LABEL", "ZPL")).toThrow(
      /字段重复：sample.code 已添加过/,
    );
  });

  it("隐藏行里的重复字段不视为卡面重复（不渲染即不重复）", () => {
    const layout = layoutWith([
      { field: "sample.code", label: null, visible: true, fontSize: 12, bold: true },
      { field: "sample.code", label: null, visible: false, fontSize: 12, bold: false },
    ]);
    expect(() => compileLayout(layout, "SAMPLE_LABEL", "ZPL")).not.toThrow();
  });
});

describe("P0-3 发布前置校验：非法/溢出版式编译即被拒", () => {
  it("块字段全部非法时 compileLayout 抛白名单错误（publish 走 compile 会被拦下）", () => {
    const layout = layoutWith([
      { field: "order.doesNotExist", label: null, visible: true, fontSize: 12, bold: true },
    ]);
    expect(() => compileLayout(layout, "SAMPLE_LABEL", "ZPL")).toThrow(
      /不支持的字段：order.doesNotExist/,
    );
  });
});

describe("P1-5 画布尺寸跟随版面", () => {
  it("解析 pageSize 为点数", () => {
    expect(labelCanvasFromPageSize("100x100")).toMatchObject({ width: 800, height: 800 });
    expect(labelCanvasFromPageSize("100x60")).toMatchObject({ width: 800, height: 480 });
    expect(labelCanvasFromPageSize("80x50")).toMatchObject({ width: 640, height: 400 });
    expect(labelCanvasFromPageSize(null)).toMatchObject({ width: 640, height: 400 });
  });

  it("ZPL 编译出的 ^PW/^LL 与声明版面一致", () => {
    const layout = layoutWith([]);
    const zpl80 = compileLayout(layout, "SAMPLE_LABEL", "ZPL", "80x50").body;
    expect(zpl80).toContain("^PW640");
    expect(zpl80).toContain("^LL400");

    const zpl100 = compileLayout(layout, "SAMPLE_LABEL", "ZPL", "100x100").body;
    expect(zpl100).toContain("^PW800");
    expect(zpl100).toContain("^LL800");
  });

  it("TSPL 编译出的 SIZE 与声明版面一致", () => {
    const tspl60 = compileLayout(layoutWith([]), "SAMPLE_LABEL", "TSPL", "100x60").body;
    expect(tspl60).toContain("SIZE 100 mm,60 mm");
  });

  it("同一二维码尺寸在 100×100 上通过、在 80×50 上超限（判定结果不同）", () => {
    // 78mm → 65*10 = 650 点；80×50 可用 610 点（超限），100×100 可用 770 点（通过）。
    const layout = layoutWith([], 78);
    expect(() => compileLayout(layout, "SAMPLE_LABEL", "ZPL", "80x50")).toThrow(/超出/);
    expect(() => compileLayout(layout, "SAMPLE_LABEL", "ZPL", "100x100")).not.toThrow();
  });
});

describe("P0-1 系统标签图元：箱唛/测试标签", () => {
  const values: TemplateValues = {
    scalars: { "card.qrImage": "data:image/png;base64,AAAA" },
    loops: {},
  };

  it("箱唛返回 800×800 画布且含二维码图元", () => {
    const preview = buildLabelPreview({
      isSystem: true,
      format: "ZPL",
      values,
      pageSize: "100x100",
      kind: "BOX_LABEL",
      qrImage: "data:image/png;base64,AAAA",
    });
    expect(preview).not.toBeNull();
    expect(preview?.width).toBe(800);
    expect(preview?.height).toBe(800);
    expect(preview?.elements.some((e) => e.type === "qr")).toBe(true);
    expect(preview?.elements.length).toBeGreaterThan(3);
  });

  it("测试标签返回 800×480 画布", () => {
    const preview = buildLabelPreview({
      isSystem: true,
      format: "ZPL",
      values,
      pageSize: "100x60",
      kind: "TEST_LABEL",
    });
    expect(preview).not.toBeNull();
    expect(preview?.width).toBe(800);
    expect(preview?.height).toBe(480);
  });
});

describe("P0-2 预览降级渲染", () => {
  function baseValues(): TemplateValues {
    return {
      scalars: {
        "tenant.name": "织序公司",
        "tenant.brand": "织序",
        "sample.code": "FM-220",
        "sample.name": "精梳棉汗布",
        "sample.composition": "100% 棉",
        "sample.weight": "220g",
        "salesperson.name": "孙律师",
        "salesperson.phone": null, // 缺必填
        "meta.printedAt": "2026-11-29 10:00",
        "card.qrImage": "data:image/png;base64,AAAA",
        "card.qr": "https://example.com/s/FM-220",
      },
      loops: {},
    };
  }

  it("原始 values 缺 salesperson.phone → assertSampleCardPrintable 仍硬拦（入队/试打路径）", () => {
    expect(() => assertSampleCardPrintable(baseValues())).toThrow(/salesperson.phone/);
  });

  it("prepareSampleCardPreviewValues 用「—」占位并给出 warning，不再抛", () => {
    const prepared = prepareSampleCardPreviewValues(baseValues());
    expect(prepared.values.scalars["salesperson.phone"]).toBe("—");
    expect(prepared.warnings).toContain("正式打印前需补：业务员电话");
    expect(() => assertSampleCardPrintable(prepared.values)).not.toThrow();
  });

  it("占位后模板正文可正常渲染（不再因缺字段抛错）", () => {
    const prepared = prepareSampleCardPreviewValues(baseValues());
    const html = renderTemplate("<p>{{salesperson.phone}}</p>", "SAMPLE_LABEL", prepared.values, {
      format: "HTML",
    });
    expect(html).toContain("—");
  });

  it("字段齐全时无 warning、原值保留", () => {
    const values = baseValues();
    values.scalars["salesperson.phone"] = "13800000000";
    const prepared = prepareSampleCardPreviewValues(values);
    expect(prepared.warnings).toHaveLength(0);
    expect(prepared.values.scalars["salesperson.phone"]).toBe("13800000000");
  });
});
