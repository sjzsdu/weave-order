import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { parseInboxLimit } from "../src/http/messages.controllers";

/**
 * `GET /api/messages/inbox?limit=` 的边界。
 *
 * 非法值必须当场 400：静默回退默认值会让前端「请求了 200 条却只回 50 条」，
 * 而静默截断会让最后几条留言永远看不见。
 */
describe("收件箱 limit 校验", () => {
  it("缺省与空串回落到 50", () => {
    expect(parseInboxLimit(undefined)).toBe(50);
    expect(parseInboxLimit("")).toBe(50);
  });

  it("合法值原样生效（含边界 1 与 100）", () => {
    expect(parseInboxLimit("1")).toBe(1);
    expect(parseInboxLimit("100")).toBe(100);
    expect(parseInboxLimit(" 25 ")).toBe(25);
  });

  it("越界、非整数、重复参数一律 400", () => {
    for (const raw of ["0", "101", "-1", "1.5", "abc", ""]) {
      if (raw === "") continue;
      expect(() => parseInboxLimit(raw), raw).toThrow(BadRequestException);
    }
    expect(() => parseInboxLimit(["10", "20"])).toThrow(BadRequestException);
  });
});
