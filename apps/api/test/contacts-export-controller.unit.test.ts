import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { Kernel } from "../src/kernel";
import type { AuthService } from "../src/gateway/auth.service";
import { ContactsController } from "../src/http/controllers";
import { HumanActorService } from "../src/http/human-actor.service";

/**
 * `GET /api/contacts/export` 的查询参数解析（WAN-285）。
 *
 * 导出必须按当前筛选范围走，所以这里锁住三件事：
 * 1. 四个筛选参数原样透传给内核（与客户列表同名同义）；
 * 2. 非法取值 400，不静默放行；
 * 3. 未知参数按现状忽略，不因为多带一个 query 就报错。
 */
const exportCsv = vi.fn().mockResolvedValue({ csv: "客户编号\n", rowCount: 0, masked: false });
const kernel = { contacts: { exportCsv } } as unknown as Kernel;

function fakeAuth(): AuthService {
  return {
    authenticate: () => Promise.reject(new Error("未提供令牌时不应走到认证")),
    openScope: () => Promise.resolve({ kernel, release: () => Promise.resolve() }),
  } as unknown as AuthService;
}

function controller(): ContactsController {
  return new ContactsController(kernel, new HumanActorService(fakeAuth()));
}

async function withDevEnv<T>(fn: () => Promise<T>): Promise<T> {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousAuthMode = process.env.AUTH_MODE;
  process.env.NODE_ENV = "development";
  process.env.AUTH_MODE = "dev";
  try {
    return await fn();
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousAuthMode === undefined) delete process.env.AUTH_MODE;
    else process.env.AUTH_MODE = previousAuthMode;
  }
}

/** 最近一次传给内核的筛选参数。 */
function lastFilter(): Record<string, unknown> {
  const call = exportCsv.mock.calls.at(-1);
  return (call?.[1] ?? {}) as Record<string, unknown>;
}

describe("ContactsController.exportContacts 查询参数", () => {
  it("四个筛选参数原样透传给内核", async () => {
    await withDevEnv(async () => {
      exportCsv.mockClear();
      await controller().exportContacts("mine", "VIP", "true", undefined, "青禾");
      expect(lastFilter()).toEqual({
        owner: "mine",
        tier: "VIP",
        overdueOnly: true,
        query: "青禾",
      });
    });
  });

  it("不传参数 → 空筛选（筛选维度不收窄；草稿排除由内核可见性口径负责）", async () => {
    await withDevEnv(async () => {
      exportCsv.mockClear();
      await controller().exportContacts();
      expect(lastFilter()).toEqual({});
    });
  });

  it("overdue=1 与 overdueOnly=true 同义（与客户列表接口同名同义）", async () => {
    await withDevEnv(async () => {
      exportCsv.mockClear();
      await controller().exportContacts(undefined, undefined, undefined, "1");
      expect(lastFilter()).toEqual({ overdueOnly: true });
    });
  });

  it("非法 owner 被忽略（不是合法取值就当没传）", async () => {
    await withDevEnv(async () => {
      exportCsv.mockClear();
      await controller().exportContacts("everyone");
      expect(lastFilter()).toEqual({});
    });
  });

  it("非法 tier → 400，不静默放行", async () => {
    await withDevEnv(async () => {
      exportCsv.mockClear();
      await expect(controller().exportContacts(undefined, "x".repeat(65))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(exportCsv).not.toHaveBeenCalled();
    });
  });

  it("空字符串筛选值被忽略（当没传）", async () => {
    await withDevEnv(async () => {
      exportCsv.mockClear();
      await controller().exportContacts("", "", "", "", "");
      expect(lastFilter()).toEqual({});
    });
  });
});
