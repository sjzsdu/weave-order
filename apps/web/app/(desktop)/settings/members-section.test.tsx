// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@weave-order/core";
import type { ApiClient } from "@weave-order/core";
import type { TeamInvite } from "@weave-order/schema";
import { MembersSection } from "./members-section";

const mocks = vi.hoisted(() => ({
  api: {
    listTeam: vi.fn(),
    inviteMember: vi.fn(),
    revokeInvite: vi.fn(),
    updateTeamMember: vi.fn(),
    setTeamMemberStatus: vi.fn(),
  } as unknown as ApiClient,
}));

vi.mock("@/providers", () => ({ useApi: () => mocks.api }));
vi.mock("@/analytics", () => ({ track: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIVE: TeamInvite = {
  membershipId: "11111111-1111-4111-8111-111111111111",
  email: "zhang@yunjin.cn",
  displayName: "张敏",
  role: "SALES",
  dataScope: "OWN",
  status: "ACTIVE",
  url: null,
  expiresAt: null,
  createdAt: "2026-11-20T02:00:00.000Z",
  delivery: null,
};

const INVITED: TeamInvite = {
  membershipId: "22222222-2222-4222-8222-222222222222",
  email: "li@yunjin.cn",
  displayName: null,
  role: "SALES",
  dataScope: "OWN",
  status: "INVITED",
  url: null,
  expiresAt: null,
  createdAt: "2026-11-21T02:00:00.000Z",
  delivery: null,
};

/** 第三个人：不是本人，才能测「调整」与「停用」两条行内动作。 */
const OTHER: TeamInvite = {
  membershipId: "33333333-3333-4333-8333-333333333333",
  email: "wang@yunjin.cn",
  displayName: "王强",
  role: "MANAGER",
  dataScope: "ALL",
  status: "ACTIVE",
  url: null,
  expiresAt: null,
  createdAt: "2026-11-22T02:00:00.000Z",
  delivery: null,
};

const AUTH_ERROR = new ApiError(401, "UNAUTHENTICATED", "unauthorized");
const SERVER_ERROR = new ApiError(500, "INTERNAL", "请求失败（HTTP 500）");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(canManage = true): Promise<void> {
  await act(async () => {
    root.render(
      <MembersSection
        selfMembershipId={ACTIVE.membershipId}
        canManage={canManage}
        canGrantOwner={false}
        currency="CNY"
        role="OWNER"
      />,
    );
    // 成员名单是异步读的：把这一轮 promise 冲掉，行才会出现在 DOM 里。
    await Promise.resolve();
  });
  // 失败分支要经过 catch 与 finally 两跳，再冲一次定时器保证状态已经落地。
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 名单里多一个人，便于触发「调整 / 停用」这类只对非本人开放的行内动作。 */
async function renderWithOthers(): Promise<void> {
  mocks.api.listTeam = vi.fn().mockResolvedValue([ACTIVE, INVITED, OTHER]) as never;
  await render();
}

function byText(tag: string, text: string): Element | null {
  const nodes = Array.from(container.querySelectorAll(tag));
  return nodes.find((node) => (node.textContent ?? "").includes(text)) ?? null;
}

/** 标题「成员」旁的计数徽标；不能用 includes("成员") 找 h2，会撞上「邀请成员」。 */
function memberCountBadge(): Element | null {
  const heads = Array.from(container.querySelectorAll(".wx-card-head"));
  const head = heads.find((node) => node.querySelector("h2")?.textContent === "成员");
  return head?.querySelector("span.sub") ?? null;
}

/** 受控输入要改原生 value 再发 input 事件，React 才认这次改动。 */
function setInputValue(input: HTMLInputElement, value: string): void {
  // React 在实例上装了 value 跟踪器，必须走原型上的原生 setter，
  // 否则 React 认为值没变，不触发 onChange。
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  const setter = Reflect.get(descriptor ?? {}, "set") as
    | ((next: string) => void)
    | undefined;
  setter?.bind(input)?.(value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  mocks.api.listTeam = vi.fn().mockResolvedValue([ACTIVE, INVITED]) as never;
  mocks.api.revokeInvite = vi.fn().mockResolvedValue(undefined) as never;
  mocks.api.inviteMember = vi.fn() as never;
});

afterEach(() => {
  void act(() => root.unmount());
  container.remove();
});

describe("成员与权限 · 邀请表单", () => {
  it("「数据范围」下拉真的是范围，通知方式另有一个控件（WAN-383）", async () => {
    await render();
    const scope = container.querySelector<HTMLSelectElement>('select[aria-label="数据范围"]');
    expect(scope).not.toBeNull();
    const scopeValues = Array.from(scope?.options ?? []).map((option) => option.value);
    expect(scopeValues).toEqual(["ALL", "TEAM", "OWN"]);

    const channel = container.querySelector<HTMLSelectElement>('select[aria-label="通知方式"]');
    expect(channel).not.toBeNull();
    const channelValues = Array.from(channel?.options ?? []).map((option) => option.value);
    expect(channelValues).toEqual(["email", "sms"]);
  });

  it("可见标签与控件一致：数据范围旁边没有邮件 / 短信选项", async () => {
    await render();
    const scopeLabel = byText("label", "数据范围");
    expect(scopeLabel).not.toBeNull();
    const select = scopeLabel?.querySelector("select");
    const texts = Array.from(select?.options ?? []).map((option) => option.textContent ?? "");
    expect(texts.join("|")).not.toContain("邮件");
    expect(texts.join("|")).not.toContain("短信");
  });
});

describe("成员与权限 · 计数口径", () => {
  it("待接受的邀请也进桶，三个桶加起来等于总人数（WAN-383）", async () => {
    await render();
    const hint = byText("span", "启用");
    expect(hint?.textContent).toContain("共 2 人");
    expect(hint?.textContent).toContain("1 启用");
    expect(hint?.textContent).toContain("0 停用");
    expect(hint?.textContent).toContain("1 待接受");
  });
});

describe("成员与权限 · 标题徽标口径（WAN-393）", () => {
  it("名单读失败（500）：标题徽标不说「0」，与「人数未知」一致", async () => {
    mocks.api.listTeam = vi.fn().mockRejectedValue(SERVER_ERROR) as never;
    await render();
    expect(container.textContent).toContain("名单没读出来，人数未知");
    const badge = memberCountBadge();
    expect(badge).not.toBeNull();
    expect(badge?.textContent).not.toBe("0");
    expect(badge?.textContent).toBe("—");
  });

  it("接口成功但返回空名单：徽标照常显示 0，空态照常出现", async () => {
    mocks.api.listTeam = vi.fn().mockResolvedValue([]) as never;
    await render();
    expect(memberCountBadge()?.textContent).toBe("0");
    expect(container.textContent).toContain("没有匹配的成员");
    expect(container.textContent).toContain("共 0 人");
  });
});

describe("成员与权限 · 中文口径（WAN-447）", () => {
  it("角色与数据范围只显示中文，枚举只留在 title", async () => {
    await render();
    const chip = container.querySelector('.wx-tag[title="SALES"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toBe("销售");
    const scope = container.querySelector('[title="OWN"]');
    expect(scope).not.toBeNull();
    expect(scope?.textContent).toBe("本人");
    expect(container.textContent).not.toContain("OWNER");
    expect(container.textContent).not.toContain("SALES");
  });
});

describe("成员与权限 · 无权限态（WAN-449）", () => {
  it("没有调整权限时不渲染行内按钮，只说清谁能改", async () => {
    await render(false);
    expect(container.textContent).toContain("调整成员需要老板或经理");
    expect(byText("button", "调整")).toBeNull();
    expect(byText("button", "停用")).toBeNull();
    // 邀请表单整块不渲染：不留「点不动的控件」。
    expect(container.querySelector("form")).toBeNull();
  });
});

describe("成员与权限 · 筛选 0 结果（WAN-449）", () => {
  it("筛选没有匹配时不显示总人数，避免与空态自相矛盾", async () => {
    await render();
    const search = container.querySelector<HTMLInputElement>('input[aria-label="搜索成员"]');
    expect(search).not.toBeNull();
    act(() => {
      setInputValue(search as HTMLInputElement, "查无此人");
    });
    expect(container.textContent).toContain("没有匹配的成员");
    expect(container.textContent).toContain("当前筛选没有匹配的成员");
    expect(container.textContent).not.toContain("共 2 人");
  });
});

describe("成员与权限 · 撤销邀请", () => {
  it("先要点一次确认，真撤销要再点一次（WAN-383）", async () => {
    await render();
    const revokeButton = byText("button", "撤销邀请");
    expect(revokeButton).not.toBeNull();
    expect(mocks.api.revokeInvite).not.toHaveBeenCalled();

    act(() => {
      revokeButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(mocks.api.revokeInvite).not.toHaveBeenCalled();
    expect(byText("span", "撤销后原链接失效？")).not.toBeNull();

    const confirm = byText("button", "确认撤销");
    expect(confirm).not.toBeNull();
    await act(async () => {
      confirm?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(mocks.api.revokeInvite).toHaveBeenCalledWith(INVITED.membershipId);
  });

  it("取消确认后不会撤销", async () => {
    await render();
    act(() => {
      byText("button", "撤销邀请")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    act(() => {
      byText("button", "取消")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(mocks.api.revokeInvite).not.toHaveBeenCalled();
    expect(byText("span", "撤销后原链接失效？")).toBeNull();
  });
});

describe("成员与权限 · 失败提示口径（WAN-389）", () => {
  it("名单读失败（401）：给「重新登录」入口，且不再同时说「没有匹配的成员」", async () => {
    mocks.api.listTeam = vi.fn().mockRejectedValue(AUTH_ERROR) as never;
    await render();
    expect(byText("b", "登录状态异常")).not.toBeNull();
    expect(byText("a", "重新登录")).not.toBeNull();
    expect(container.textContent).not.toContain("没有匹配的成员");
  });

  it("名单读失败（500）：给标题、不露英文原文，也不显示「没有匹配的成员」", async () => {
    mocks.api.listTeam = vi.fn().mockRejectedValue(SERVER_ERROR) as never;
    await render();
    expect(byText("b", "服务暂时不可用")).not.toBeNull();
    expect(byText("button", "重试")).not.toBeNull();
    expect(container.textContent).not.toContain("HTTP 500");
    expect(container.textContent).not.toContain("没有匹配的成员");
  });

  it("名单读失败时不谎报「共 0 人」", async () => {
    mocks.api.listTeam = vi.fn().mockRejectedValue(SERVER_ERROR) as never;
    await render();
    expect(container.textContent).toContain("名单没读出来，人数未知");
    expect(container.textContent).not.toContain("共 0 人");
  });

  it("邀请失败：带标题，401 还给「重新登录」", async () => {
    await render();
    mocks.api.inviteMember = vi.fn().mockRejectedValue(AUTH_ERROR) as never;
    const email = container.querySelector<HTMLInputElement>('input[aria-label="邮箱"]');
    expect(email).not.toBeNull();
    act(() => {
      setInputValue(email as HTMLInputElement, "new@yunjin.cn");
    });
    const form = container.querySelector("form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(mocks.api.inviteMember).toHaveBeenCalledWith(
      expect.objectContaining({ email: "new@yunjin.cn" }),
    );
    expect(byText("b", "登录状态异常")).not.toBeNull();
    expect(byText("a", "重新登录")).not.toBeNull();
  });

  it("保存失败：行内提示带标题，不再只剩一句说明", async () => {
    await renderWithOthers();
    mocks.api.updateTeamMember = vi.fn().mockRejectedValue(
      new ApiError(400, "REQUEST_REJECTED", "审批额度不能超过 1000 万"),
    ) as never;
    act(() => {
      byText("button", "调整")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      byText("button", "保存")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(byText("b", "保存失败")).not.toBeNull();
    expect(container.textContent).toContain("审批额度不能超过 1000 万");
  });

  it("撤销失败：行内提示带标题", async () => {
    await render();
    mocks.api.revokeInvite = vi.fn().mockRejectedValue(
      new ApiError(400, "REQUEST_REJECTED", "这个邀请已经被撤销过了"),
    ) as never;
    act(() => {
      byText("button", "撤销邀请")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      byText("button", "确认撤销")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(byText("b", "撤销失败")).not.toBeNull();
    expect(container.textContent).toContain("这个邀请已经被撤销过了");
  });

  it("停用失败：行内提示带标题，401 还给「重新登录」", async () => {
    await renderWithOthers();
    mocks.api.setTeamMemberStatus = vi.fn().mockRejectedValue(AUTH_ERROR) as never;
    await act(async () => {
      byText("button", "停用")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(byText("b", "登录状态异常")).not.toBeNull();
    expect(byText("a", "重新登录")).not.toBeNull();
  });
});
