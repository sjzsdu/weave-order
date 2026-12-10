import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError } from "@weave-order/core";
import { ApiErrorNotice } from "./api-error-notice";

function render(props: {
  error: unknown;
  fallbackTitle?: string;
  onRetry?: () => void;
}): string {
  return renderToStaticMarkup(<ApiErrorNotice {...props} />);
}

describe("接口失败提示", () => {
  it("网络失败给中文说明与重试，不露英文原文", () => {
    const html = render({
      error: new TypeError("Failed to fetch"),
      onRetry: () => undefined,
    });
    expect(html).toContain("网络连接失败");
    expect(html).toContain("重试");
    expect(html).not.toContain("Failed to fetch");
  });

  it("登录失效才提示重新登录", () => {
    const html = render({ error: new ApiError(401, "UNAUTHENTICATED", "unauthorized") });
    expect(html).toContain("登录状态异常");
    expect(html).toContain("重新登录");
  });

  it("服务端故障给重试，不说成登录问题", () => {
    const html = render({
      error: new ApiError(500, "INTERNAL", "请求失败（HTTP 500）"),
      onRetry: () => undefined,
    });
    expect(html).toContain("服务暂时不可用");
    expect(html).toContain("重试");
    expect(html).not.toContain("重新登录");
  });

  it("没给重试回调时不给重试按钮", () => {
    const html = render({ error: new TypeError("Failed to fetch") });
    expect(html).not.toContain(">重试<");
  });

  it("业务拒绝保留服务端中文说明", () => {
    const html = render({ error: new ApiError(400, "REQUEST_REJECTED", "克重下限不能大于上限") });
    expect(html).toContain("克重下限不能大于上限");
  });
});
