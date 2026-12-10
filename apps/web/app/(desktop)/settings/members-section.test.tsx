// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function render(): Promise<void> {
  await act(async () => {
    root.render(
      <MembersSection
        selfMembershipId={ACTIVE.membershipId}
        canManage
        canGrantOwner={false}
        currency="CNY"
        role="OWNER"
      />,
    );
    // 成员名单是异步读的：把这一轮 promise 冲掉，行才会出现在 DOM 里。
    await Promise.resolve();
  });
}

function byText(tag: string, text: string): Element | null {
  const nodes = Array.from(container.querySelectorAll(tag));
  return nodes.find((node) => (node.textContent ?? "").includes(text)) ?? null;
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
