import { describe, expect, it } from "vitest";
import { ApiError } from "@weave-order/core";
import { shipmentWriteFailure } from "../src/lib/shipment-failure";

/**
 * 写失败 → 页面动作的映射（C-002「失败语义」）。
 *
 * 关键在于「要不要重读」：409 与 422 说明手上的数字旧了，必须重读快照再让用户按
 * 最新可建量调整；403 是权限问题，重读没有意义、更不能重试写。
 */

describe("发货写失败映射", () => {
  it("409 视为快照过时：要求重读最新可建量", () => {
    const failure = shipmentWriteFailure(
      new ApiError(409, "KERNEL_REJECTED", "发货单状态已变化，请刷新后重试"),
    );
    expect(failure.kind).toBe("conflict");
    expect(failure.reload).toBe(true);
    expect(failure.message).toContain("最新可建量");
  });

  it("403 视为无权限：明确「未执行」，且不重读、不重试", () => {
    const failure = shipmentWriteFailure(new ApiError(403, "PERMISSION_DENIED", "缺少订单写权限"));
    expect(failure.kind).toBe("forbidden");
    expect(failure.reload).toBe(false);
    expect(failure.message).toContain("未执行");
  });

  it("422 用服务端原文（它带着最新数量），同时重读快照", () => {
    const failure = shipmentWriteFailure(
      new ApiError(
        422,
        "KERNEL_REJECTED",
        "发货数量超过可建量：全棉斜纹 40S 订购 600，可建 0，本次 1",
        { reason: "QUANTITY_EXCEEDED" },
      ),
    );
    expect(failure.kind).toBe("rejected");
    expect(failure.reload).toBe(true);
    expect(failure.message).toContain("可建 0");
  });

  it("断网不假装成功：给出「没有提交成功」的说法", () => {
    const failure = shipmentWriteFailure(new TypeError("Failed to fetch"));
    expect(failure.kind).toBe("offline");
    expect(failure.reload).toBe(false);
    expect(failure.message).toContain("没有提交成功");
  });

  it("未知错误保留原文，不吞成「操作失败」", () => {
    const failure = shipmentWriteFailure(new Error("Something specific"));
    expect(failure.kind).toBe("unknown");
    expect(failure.message).toBe("Something specific");
  });
});
