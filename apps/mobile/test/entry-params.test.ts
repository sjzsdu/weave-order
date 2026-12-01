import { describe, expect, it } from "vitest";
import {
  cameraEntrySchema,
  createQuoteEntrySession,
  parseCameraMode,
  parseQuoteEntryQuery,
  quoteEntrySchema,
  resolveQuoteEntry,
} from "../src/lib/entry-params";

describe("报价入口参数", () => {
  it("默认入口是粘贴原话", () => {
    expect(parseQuoteEntryQuery({})).toEqual({ mode: "paste" });
    expect(resolveQuoteEntry(null)).toEqual({ mode: "paste" });
  });

  it("paste 允许带样品或客户", () => {
    expect(quoteEntrySchema.safeParse({ mode: "paste", sampleId: "s-1" }).success).toBe(true);
    expect(quoteEntrySchema.safeParse({ mode: "paste", customerId: "c-1" }).success).toBe(true);
  });

  it("带目标的入口必须给 id", () => {
    expect(quoteEntrySchema.safeParse({ mode: "sample" }).success).toBe(false);
    expect(quoteEntrySchema.safeParse({ mode: "sample", sampleId: "s-1" }).success).toBe(true);
    expect(quoteEntrySchema.safeParse({ mode: "customer" }).success).toBe(false);
    expect(quoteEntrySchema.safeParse({ mode: "customer", customerId: "c-1" }).success).toBe(true);
    expect(quoteEntrySchema.safeParse({ mode: "edit" }).success).toBe(false);
    expect(quoteEntrySchema.safeParse({ mode: "edit", quoteId: "q-1" }).success).toBe(true);
  });

  it("改价入口不接受把 customerId 当 quoteId 混用", () => {
    const parsed = quoteEntrySchema.safeParse({ mode: "edit", customerId: "c-1" });
    expect(parsed.success).toBe(false);
  });

  it("非法 mode 退回默认入口，而不是把半截参数带进页面", () => {
    expect(parseQuoteEntryQuery({ mode: "voice" })).toEqual({ mode: "paste" });
    expect(parseQuoteEntryQuery({ mode: "sample" })).toEqual({ mode: "paste" });
  });

  it("旧报价深链只带 quoteId 仍进入同一报价", () => {
    expect(parseQuoteEntryQuery({ quoteId: "q-legacy" })).toEqual({
      mode: "edit",
      quoteId: "q-legacy",
    });
  });

  it("深链 query 能还原出完整入口", () => {
    expect(parseQuoteEntryQuery({ mode: "edit", quoteId: "q-9" })).toEqual({
      mode: "edit",
      quoteId: "q-9",
    });
  });

  it("本地暂存优先于 query；暂存是脏数据时退回 query", () => {
    expect(
      resolveQuoteEntry({ mode: "paste", customerId: "c-2" }, { mode: "edit", quoteId: "q-1" }),
    ).toEqual({ mode: "paste", customerId: "c-2" });
    expect(resolveQuoteEntry({ mode: "nope" }, { mode: "edit", quoteId: "q-1" })).toEqual({
      mode: "edit",
      quoteId: "q-1",
    });
  });
});

describe("相机入口参数", () => {
  it("六种模式都能过校验", () => {
    for (const mode of ["find", "waybill", "sample", "signature", "cargo", "receipt"] as const) {
      expect(cameraEntrySchema.safeParse({ mode }).success).toBe(true);
    }
  });

  it("未知模式被拒绝", () => {
    expect(cameraEntrySchema.safeParse({ mode: "scan" }).success).toBe(false);
    expect(parseCameraMode("scan")).toBeNull();
    expect(parseCameraMode(null)).toBeNull();
    expect(parseCameraMode("find")).toBe("find");
  });
});

/**
 * 「一次消费」状态机：Taro 的首屏是 useDidShow 先于挂载 effect，
 * 两处各自读暂存值会让后读的默认 paste 覆盖掉 edit / customer（WAN-183 第 2 轮 FAIL）。
 */
function fakeSource(values: unknown[]) {
  const queue = [...values];
  return { take: () => (queue.length > 0 ? queue.shift() : null) };
}

describe("报价入口的消费顺序", () => {
  it("挂载消费入口后，首次显示的 resume 返回 null（不会用默认 paste 覆盖）", () => {
    const session = createQuoteEntrySession(fakeSource([{ mode: "customer", customerId: "c-7" }]));
    expect(session.mount({})).toEqual({ mode: "customer", customerId: "c-7" });
    expect(session.resume()).toBeNull();
  });

  it("挂载结果只算一次，后续渲染拿到同一份入口", () => {
    const source = fakeSource([
      { mode: "edit", quoteId: "q-1" },
      { mode: "sample", sampleId: "s-1" },
    ]);
    const session = createQuoteEntrySession(source);
    expect(session.mount({})).toEqual({ mode: "edit", quoteId: "q-1" });
    expect(session.mount({})).toEqual({ mode: "edit", quoteId: "q-1" });
    // 第二次挂载调用没有消费掉第二份暂存值，resume 才能拿到它。
    expect(session.resume()).toEqual({ mode: "sample", sampleId: "s-1" });
  });

  it("仅 query 深链：没有暂存值时按 query 进入对应模式", () => {
    const session = createQuoteEntrySession(fakeSource([]));
    expect(session.mount({ mode: "edit", quoteId: "q-3" })).toEqual({
      mode: "edit",
      quoteId: "q-3",
    });
    expect(session.resume()).toBeNull();
  });

  it("没有暂存值也没有 query 时是默认粘贴入口", () => {
    const session = createQuoteEntrySession(fakeSource([]));
    expect(session.mount()).toEqual({ mode: "paste" });
  });

  it("再次显示拿到新入口时返回新入口（tab 复用）", () => {
    const session = createQuoteEntrySession(
      fakeSource([
        { mode: "edit", quoteId: "q-1" },
        { mode: "customer", customerId: "c-2" },
      ]),
    );
    expect(session.mount({})).toEqual({ mode: "edit", quoteId: "q-1" });
    expect(session.resume()).toEqual({ mode: "customer", customerId: "c-2" });
    expect(session.resume()).toBeNull();
  });
});
