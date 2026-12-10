import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api-client";
import { isNetworkFailure, triageApiError } from "../src/api-failure";

describe("接口失败分流", () => {
  it("fetch 失败算网络问题，给重试而不是重新登录", () => {
    const failure = triageApiError(new TypeError("Failed to fetch"));
    expect(failure.kind).toBe("network");
    expect(failure.canRetry).toBe(true);
    expect(failure.needsLogin).toBe(false);
    expect(failure.title).toBe("网络连接失败");
  });

  it("网络失败不暴露英文原文", () => {
    const failure = triageApiError(new TypeError("Failed to fetch"));
    expect(failure.detail).not.toContain("Failed to fetch");
    expect(failure.detail).toContain("重试");
  });

  it("401 归到登录态，才提示重新登录", () => {
    const failure = triageApiError(new ApiError(401, "UNAUTHENTICATED", "unauthorized"));
    expect(failure.kind).toBe("auth");
    expect(failure.needsLogin).toBe(true);
  });

  it("403 归到权限，不提示重新登录", () => {
    const failure = triageApiError(new ApiError(403, "FORBIDDEN", "没有权限"));
    expect(failure.kind).toBe("forbidden");
    expect(failure.needsLogin).toBe(false);
  });

  it("5xx 归到服务端，可重试", () => {
    const failure = triageApiError(new ApiError(500, "INTERNAL", "请求失败（HTTP 500）"));
    expect(failure.kind).toBe("server");
    expect(failure.canRetry).toBe(true);
  });

  it("4xx 业务拒绝保留服务端中文说明", () => {
    const failure = triageApiError(new ApiError(400, "REQUEST_REJECTED", "克重下限不能大于上限"));
    expect(failure.kind).toBe("rejected");
    expect(failure.detail).toBe("克重下限不能大于上限");
  });

  it("KERNEL_REJECTED 是业务拒绝，不是权限问题", () => {
    const failure = triageApiError(new ApiError(422, "KERNEL_REJECTED", "确认卡已过期，请重新发起"));
    expect(failure.kind).toBe("rejected");
    expect(failure.detail).toBe("确认卡已过期，请重新发起");
  });

  it("4xx 的英文原文收成中文兜底", () => {
    const failure = triageApiError(new ApiError(400, "REQUEST_REJECTED", "Bad Request"));
    expect(failure.detail).not.toContain("Bad Request");
    expect(failure.detail).toMatch(/[一-鿿]/);
  });

  it("未知异常仍给中文说明与重试", () => {
    const failure = triageApiError(new Error("boom"), "样品图墙不可用");
    expect(failure.kind).toBe("unknown");
    expect(failure.title).toBe("样品图墙不可用");
    expect(failure.canRetry).toBe(true);
  });

  it("网络判定不把业务异常误伤", () => {
    expect(isNetworkFailure(new ApiError(500, "INTERNAL", "x"))).toBe(false);
    expect(isNetworkFailure(new TypeError("Failed to fetch"))).toBe(true);
  });
});
