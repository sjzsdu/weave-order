import type { Membership } from "@weave-order/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OnboardingService } from "../src/onboarding/onboarding.service";
import type { DatabaseProvider } from "../src/platform/database.provider";

/**
 * 邀请成员时数据范围要真的落到内核（WAN-383）。
 *
 * 以前邀请表单上的「数据范围」其实是通知方式，管理员配了等于没配；
 * 现在契约里有 dataScope，这里锁住「界面选的 = 写进内核的」。
 */
const mocks = vi.hoisted(() => ({
  inviteMember: vi.fn(),
  getTenant: vi.fn(),
}));

vi.mock("../src/kernel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/kernel")>();
  return {
    ...actual,
    createKernel: () => ({
      tenancy: {
        inviteMember: mocks.inviteMember,
        getTenant: mocks.getTenant,
      },
    }),
  };
});

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function membership(role: Membership["role"]): Membership {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    tenantId: TENANT_ID,
    subject: "boss@example.com",
    casdoorOrg: null,
    role,
    dataScope: "ALL",
    teamId: null,
    approvalLimitAmount: null,
    status: "ACTIVE",
    createdAt: "2026-11-16T00:00:00.000Z",
    updatedAt: "2026-11-16T00:00:00.000Z",
  };
}

function service() {
  return new OnboardingService({ handle: { db: {} } } as unknown as DatabaseProvider);
}

beforeEach(() => {
  mocks.inviteMember.mockReset();
  mocks.getTenant.mockReset();
  mocks.getTenant.mockResolvedValue({ id: TENANT_ID, slug: "acme", name: "Acme" });
  mocks.inviteMember.mockImplementation((input: {
    email: string;
    role: string;
    dataScope?: string;
  }) =>
    Promise.resolve({
      id: "44444444-4444-4444-8444-444444444444",
      tenantId: TENANT_ID,
      subject: input.email,
      casdoorOrg: null,
      role: input.role,
      dataScope: input.dataScope ?? "OWN",
      teamId: null,
      approvalLimitAmount: null,
      status: "INVITED",
      createdAt: "2026-11-16T00:00:00.000Z",
      updatedAt: "2026-11-16T00:00:00.000Z",
    }),
  );
});

describe("OnboardingService.invite · 数据范围", () => {
  it("邀请时选的数据范围会写进内核", async () => {
    await service().invite(membership("OWNER"), {
      email: "li@yunjin.cn",
      role: "SALES",
      dataScope: "ALL",
      channel: "email",
    });

    expect(mocks.inviteMember).toHaveBeenCalledTimes(1);
    const [input] = mocks.inviteMember.mock.calls[0] as [
      { email: string; role: string; dataScope?: string },
      unknown,
    ];
    expect(input.dataScope).toBe("ALL");
  });

  it("没选时按「本人」落库", async () => {
    await service().invite(membership("OWNER"), {
      email: "li@yunjin.cn",
      role: "SALES",
      channel: "email",
    });

    const [input] = mocks.inviteMember.mock.calls[0] as [
      { dataScope?: string },
      unknown,
    ];
    expect(input.dataScope).toBe("OWN");
  });
});
