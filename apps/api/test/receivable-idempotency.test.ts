import { describe, expect, it } from "vitest";
import { receivableEventNamespaceV1 } from "../src/kernel/receivable-event-fingerprint";
import {
  decideIdempotency,
  generatedIdempotencyKey,
  receivableEventScopeV1,
} from "../src/kernel/receivable-idempotency";

/**
 * 幂等判定的纯逻辑（不碰数据库、不读时钟）。
 *
 * 判定只有三种结论，且必须与落库口径完全一致：
 * - proceed：没有回执 → 首次写入；
 * - replay：回执指纹一致 → 返回首次回执，不写任何行；
 * - conflict：回执指纹不同 → 409，不写任何行。
 */

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

describe("幂等判定", () => {
  it("没有回执时放行（首次写入）", () => {
    expect(decideIdempotency(null, { version: 1, hash: HASH_A })).toBe("proceed");
    expect(decideIdempotency(undefined, { version: 1, hash: HASH_A })).toBe("proceed");
  });

  it("版本与哈希都一致时判为重放", () => {
    expect(
      decideIdempotency(
        { fingerprintVersion: 1, fingerprintHash: HASH_A },
        { version: 1, hash: HASH_A },
      ),
    ).toBe("replay");
  });

  it("哈希不同判为冲突（409）", () => {
    expect(
      decideIdempotency(
        { fingerprintVersion: 1, fingerprintHash: HASH_A },
        { version: 1, hash: HASH_B },
      ),
    ).toBe("conflict");
  });

  it("协议版本不同判为冲突：不同版本的字节序列不可互相认领", () => {
    expect(
      decideIdempotency(
        { fingerprintVersion: 2, fingerprintHash: HASH_A },
        { version: 1, hash: HASH_A },
      ),
    ).toBe("conflict");
  });

  it("空哈希不等于任何哈希（不会把空回执当成同指纹）", () => {
    expect(
      decideIdempotency({ fingerprintVersion: 1, fingerprintHash: "" }, { version: 1, hash: "" }),
    ).toBe("replay");
    expect(
      decideIdempotency(
        { fingerprintVersion: 1, fingerprintHash: "" },
        { version: 1, hash: HASH_A },
      ),
    ).toBe("conflict");
  });
});

describe("幂等作用域编码", () => {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const targetId = "22222222-2222-4222-8222-222222222222";
  const key = "12345678-1234-4234-8234-123456789012";

  it("同一作用域永远得到同一串，不同维度互不影响", () => {
    const scope = {
      tenantId,
      action: "create" as const,
      targetId,
      idempotencyKey: "idem-key-0001",
    };
    expect(receivableEventScopeV1(scope)).toBe(receivableEventScopeV1({ ...scope }));
    expect(receivableEventScopeV1({ ...scope, idempotencyKey: "idem-key-0002" })).not.toBe(
      receivableEventScopeV1(scope),
    );
    expect(receivableEventScopeV1({ ...scope, action: "record_payment" })).not.toBe(
      receivableEventScopeV1(scope),
    );
    expect(receivableEventScopeV1({ ...scope, targetId: key })).not.toBe(
      receivableEventScopeV1(scope),
    );
  });

  it("维度顺序与字节协议的命名空间一致（租户 → 动作 → 目标 → 键）", () => {
    const scope = { tenantId, action: "create" as const, targetId, idempotencyKey: key };
    expect(JSON.parse(receivableEventScopeV1(scope))).toEqual(
      JSON.parse(
        receivableEventNamespaceV1({
          tenantId,
          action: scope.action,
          targetId,
          eventKey: key,
        }),
      ),
    );
  });
});

describe("服务端生成的幂等键", () => {
  it("长度落在契约区间内（8–128），不会与服务端生成物撞键", () => {
    const key = generatedIdempotencyKey();
    expect(key.length).toBeGreaterThanOrEqual(8);
    expect(key.length).toBeLessThanOrEqual(128);
    expect(generatedIdempotencyKey()).not.toBe(key);
  });
});
