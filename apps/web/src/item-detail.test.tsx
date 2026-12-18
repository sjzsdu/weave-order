// @vitest-environment node
import { describe, expect, it } from "vitest";
import ItemsPage from "../app/(desktop)/items/page";
import ItemDetailPage from "../app/(desktop)/items/[id]/page";

/**
 * WAN-421：事项入口移除后，旧列表页与详情页都用临时重定向（307）回工作台，
 * 旧分享链接不 404。redirect() 在服务端抛 NEXT_REDIRECT，digest 带目标与状态码。
 */
function redirectDigest(render: () => unknown): string {
  try {
    render();
  } catch (error) {
    return (error as { digest?: string }).digest ?? "";
  }
  return "";
}

describe("事项旧链接重定向", () => {
  it("/items 临时重定向到工作台", () => {
    expect(redirectDigest(() => ItemsPage())).toContain("NEXT_REDIRECT;replace;/workbench;307");
  });

  it("/items/<id> 临时重定向到工作台", () => {
    expect(redirectDigest(() => ItemDetailPage())).toContain(
      "NEXT_REDIRECT;replace;/workbench;307",
    );
  });
});
