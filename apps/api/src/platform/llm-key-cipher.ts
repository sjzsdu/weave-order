import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { isProductionLike } from "./runtime-mode";

/**
 * 租户自带网关 Key 的对称加密（AES-256-GCM）。
 *
 * 事实约束：
 * - 落库只有密文（`llm_settings.api_key_ciphertext`）与末 4 位（`api_key_hint`），
 *   读接口永不回显明文；解密只发生在「要发模型请求」与「连通性测试」两处。
 * - 主密钥只来自环境变量 `LLM_KEY_ENCRYPTION_SECRET`（任意 ≥32 字符的随机串，
 *   用 sha256 派生成 32 字节密钥，因此可以是 hex/base64/口令，不需要额外编码约定）。
 * - 生产态没配主密钥时**不静默降级成明文**：写入直接拒绝，读取直接报错（fail closed）。
 * - 密文格式 `v1:<iv>:<tag>:<data>`（base64），版本前缀留给以后换算法/轮转密钥。
 */
const ALGORITHM = "aes-256-gcm";
/** AAD 固定串：防止把其它用途的密文挪过来当 Key 用。 */
const AAD = Buffer.from("weave-order:llm-api-key:v1", "utf8");
/** 本地/测试的占位主密钥；生产出现即视为未配置（与其它 DEV_* 同一策略）。 */
export const DEV_LLM_KEY_ENCRYPTION_SECRET = "dev-only-llm-key-encryption-secret-0001";

export type LlmKeyEnv = { LLM_KEY_ENCRYPTION_SECRET?: string; NODE_ENV?: string; AUTH_MODE?: string };

/** 主密钥是否可用：生产态必须显式配置，本地回落到占位密钥。 */
export function hasLlmKeyEncryption(env: LlmKeyEnv = process.env): boolean {
  const secret = (env.LLM_KEY_ENCRYPTION_SECRET ?? "").trim();
  if (secret.length > 0) return secret.length >= 32;
  return !isProductionLike(env);
}

function masterKey(env: LlmKeyEnv): Buffer {
  const secret = (env.LLM_KEY_ENCRYPTION_SECRET ?? "").trim();
  if (secret.length >= 32) return createHash("sha256").update(secret).digest();
  if (isProductionLike(env)) {
    throw new Error(
      "未配置 LLM_KEY_ENCRYPTION_SECRET（≥32 字符随机串），无法加密或解密租户自带模型 Key；" +
        "请先在部署环境配置后再保存。",
    );
  }
  return createHash("sha256").update(DEV_LLM_KEY_ENCRYPTION_SECRET).digest();
}

/** Key 的末 4 位：给用户辨认是哪一把，不足以反推。 */
export function llmKeyHint(plaintext: string): string {
  const value = plaintext.trim();
  return value.length <= 4 ? value : value.slice(-4);
}

export function encryptLlmKey(
  plaintext: string,
  env: LlmKeyEnv = process.env,
): { ciphertext: string; hint: string } {
  const value = plaintext.trim();
  if (value.length < 8) throw new Error("模型 Key 至少 8 个字符");
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, masterKey(env), iv);
  cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: ["v1", iv.toString("base64"), tag.toString("base64"), data.toString("base64")].join(
      ":",
    ),
    hint: llmKeyHint(value),
  };
}

export function decryptLlmKey(ciphertext: string, env: LlmKeyEnv = process.env): string {
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("租户自带 Key 的密文格式不正确，请重新保存");
  }
  const [, iv, tag, data] = parts;
  try {
    const decipher = createDecipheriv(ALGORITHM, masterKey(env), Buffer.from(iv!, "base64"));
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(tag!, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data!, "base64")), decipher.final()]).toString(
      "utf8",
    );
  } catch (error) {
    if (error instanceof Error && error.message.includes("LLM_KEY_ENCRYPTION_SECRET")) throw error;
    // 认证失败 / 密钥被轮转：一律按「解不开」处理，绝不返回半个 Key。
    throw new Error("租户自带 Key 无法解密（LLM_KEY_ENCRYPTION_SECRET 可能已变更），请重新保存");
  }
}
