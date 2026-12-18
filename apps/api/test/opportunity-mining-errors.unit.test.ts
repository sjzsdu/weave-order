import { HttpException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { rethrowHttp } from "../src/http/controllers";
import { KernelError } from "../src/kernel";

/**
 * 挖掘入队的两个拒绝（s-020）必须带机器可读的 `error.code`：
 * 无配置 → 前端先弹配置面板；运行中重复入队 → 前端提示等本轮结束。
 * 只有人话 message 的话，前端只能靠文案匹配来分支，改文案就静默失灵。
 */
describe("挖掘入队 HTTP 错误映射", () => {
  it("无关键词配置：422 + error.code=MINING_NOT_CONFIGURED", () => {
    const caught = catchOf(
      new KernelError("KERNEL_REJECTED", "还没有配置挖掘关键词，请先设置挖掘范围", {
        reason: "MINING_NOT_CONFIGURED",
      }),
    );
    expect(caught.getStatus()).toBe(422);
    expect(caught.getResponse()).toMatchObject({
      error: { code: "MINING_NOT_CONFIGURED" },
    });
  });

  it("已有任务在跑：409 + error.code=MINING_ALREADY_ACTIVE", () => {
    const caught = catchOf(
      new KernelError("KERNEL_REJECTED", "已有挖掘任务在进行中，请等待本轮结束后再试", {
        reason: "MINING_ALREADY_ACTIVE",
      }),
    );
    expect(caught.getStatus()).toBe(409);
    expect(caught.getResponse()).toMatchObject({
      error: { code: "MINING_ALREADY_ACTIVE" },
    });
  });
});

function catchOf(error: KernelError): HttpException {
  try {
    rethrowHttp(error);
  } catch (caught) {
    if (caught instanceof HttpException) return caught;
  }
  throw new Error("rethrowHttp 未抛出 HttpException");
}
