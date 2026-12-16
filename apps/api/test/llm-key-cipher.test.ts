import { describe, expect, it } from "vitest";
import {
  DEV_LLM_KEY_ENCRYPTION_SECRET,
  decryptLlmKey,
  encryptLlmKey,
  hasLlmKeyEncryption,
  llmKeyHint,
} from "../src/platform/llm-key-cipher";

/**
 * 租户自带 Key 的加密契约。
 *
 * 这几条是「读接口永不回显明文」这条产品承诺的底层保障：
 * 密文可往返、换密钥即解不开、生产缺主密钥时拒绝写入而不是明文落库。
 */
const DEV_ENV = { NODE_ENV: "development" as const };
const SECRET_A = "a".repeat(40);
const SECRET_B = "b".repeat(40);

describe("llm-key-cipher", () => {
  it("密文可往返，且两次加密的密文不同（IV 随机）", () => {
    const env = { ...DEV_ENV, LLM_KEY_ENCRYPTION_SECRET: SECRET_A };
    const first = encryptLlmKey("sk-live-abcdefgh1234", env);
    const second = encryptLlmKey("sk-live-abcdefgh1234", env);

    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.ciphertext.startsWith("v1:")).toBe(true);
    expect(first.ciphertext).not.toContain("sk-live");
    expect(decryptLlmKey(first.ciphertext, env)).toBe("sk-live-abcdefgh1234");
    expect(decryptLlmKey(second.ciphertext, env)).toBe("sk-live-abcdefgh1234");
  });

  it("hint 只保留末 4 位", () => {
    expect(llmKeyHint("sk-live-abcdefgh1234")).toBe("1234");
    expect(llmKeyHint("abcd")).toBe("abcd");
  });

  it("换主密钥后解不开，且不会返回半个 Key", () => {
    const sealed = encryptLlmKey("sk-live-abcdefgh1234", {
      ...DEV_ENV,
      LLM_KEY_ENCRYPTION_SECRET: SECRET_A,
    });
    expect(() =>
      decryptLlmKey(sealed.ciphertext, { ...DEV_ENV, LLM_KEY_ENCRYPTION_SECRET: SECRET_B }),
    ).toThrow(/无法解密/);
  });

  it("生产态缺主密钥时拒绝写入（不静默明文落库）", () => {
    const prod = { NODE_ENV: "production" as const };
    expect(hasLlmKeyEncryption(prod)).toBe(false);
    expect(() => encryptLlmKey("sk-live-abcdefgh1234", prod)).toThrow(
      /LLM_KEY_ENCRYPTION_SECRET/,
    );
  });

  it("本地未配置主密钥时用占位密钥（可往返）", () => {
    expect(hasLlmKeyEncryption(DEV_ENV)).toBe(true);
    const sealed = encryptLlmKey("sk-local-dev-key-0001", DEV_ENV);
    expect(decryptLlmKey(sealed.ciphertext, DEV_ENV)).toBe("sk-local-dev-key-0001");
    // 占位密钥与显式密钥不是同一把：换到生产密钥后解不开。
    expect(() =>
      decryptLlmKey(sealed.ciphertext, { ...DEV_ENV, LLM_KEY_ENCRYPTION_SECRET: SECRET_A }),
    ).toThrow(/无法解密/);
    expect(DEV_LLM_KEY_ENCRYPTION_SECRET.length).toBeGreaterThan(32);
  });

  it("过短的 Key 直接拒绝", () => {
    expect(() => encryptLlmKey("short", DEV_ENV)).toThrow(/至少 8/);
  });
});
