import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/platform/env";
import {
  AsrError,
  DisabledAsrGateway,
  OpenAiCompatibleAsrGateway,
  createAsrGatewayFromEnv,
} from "../src/platform/asr";

/**
 * ASR 网关只验证「契约与失败语义」，不依赖真实凭据：
 * - 未配置时必须是显式不可用，而不是空文本成功；
 * - 已配置时按 OpenAI 兼容 multipart 发送，并把网关响应收窄成契约。
 */
describe("语音转写网关", () => {
  it("未配置时显式失败，不返回假文本", async () => {
    const gateway = new DisabledAsrGateway("未启用语音转写");
    expect(gateway.available).toBe(false);
    await expect(
      gateway.transcribe({ bytes: Buffer.from("audio"), mimeType: "audio/mpeg" }),
    ).rejects.toMatchObject({ code: "ASR_NOT_CONFIGURED" });
  });

  it("按 multipart 发送 model / language / file，并返回去除首尾空白的文本", async () => {
    const fetchImpl: typeof fetch = (url, init) => {
      const target = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      expect(target).toBe("https://gateway.example.com/v1/audio/transcriptions");
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer sk-real");
      const form = init?.body as FormData;
      expect(form.get("model")).toBe("whisper-1");
      expect(form.get("language")).toBe("zh");
      expect(form.get("file")).toBeInstanceOf(Blob);
      return Promise.resolve(
        new Response(JSON.stringify({ text: "  给青禾报 500 米  " }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const gateway = new OpenAiCompatibleAsrGateway({
      baseUrl: "https://gateway.example.com/v1/",
      apiKey: "sk-real",
      model: "whisper-1",
      timeoutMs: 5_000,
      fetchImpl,
    });

    await expect(
      gateway.transcribe({
        bytes: Buffer.from("fake-mp3"),
        mimeType: "audio/mpeg",
        language: "zh",
      }),
    ).resolves.toEqual({ text: "给青禾报 500 米", provider: "openai-compatible:whisper-1" });
  });

  it("网关非 2xx 或响应缺 text 时明确报 PROVIDER_ERROR", async () => {
    const failing = new OpenAiCompatibleAsrGateway({
      baseUrl: "https://gateway.example.com/v1",
      apiKey: "sk-real",
      model: "whisper-1",
      timeoutMs: 5_000,
      fetchImpl: () => Promise.resolve(new Response("upstream exploded", { status: 500 })),
    });
    await expect(
      failing.transcribe({ bytes: Buffer.from("fake-mp3"), mimeType: "audio/mpeg" }),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR" });

    const missingText = new OpenAiCompatibleAsrGateway({
      baseUrl: "https://gateway.example.com/v1",
      apiKey: "sk-real",
      model: "whisper-1",
      timeoutMs: 5_000,
      fetchImpl: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: "bad" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
    });
    await expect(
      missingText.transcribe({ bytes: Buffer.from("fake-mp3"), mimeType: "audio/mpeg" }),
    ).rejects.toBeInstanceOf(AsrError);
  });

  it("工厂：默认 disabled；配齐网关参数才创建真实实现", () => {
    expect(createAsrGatewayFromEnv(loadEnv({}))).toBeInstanceOf(DisabledAsrGateway);
    const env = loadEnv({
      ASR_PROVIDER: "openai-compatible",
      ASR_BASE_URL: "https://gateway.example.com/v1",
      ASR_API_KEY: "sk-real",
      ASR_MODEL: "whisper-1",
    });
    expect(createAsrGatewayFromEnv(env).name).toBe("openai-compatible:whisper-1");
  });

  it("生产态选真实 provider 但缺网关参数时拒绝启动", () => {
    const productionBase = {
      NODE_ENV: "production",
      AUTH_MODE: "oidc",
      QUOTE_SHARE_SECRET: "a".repeat(64),
      PRINT_AGENT_SECRET: "a".repeat(64),
      PERSONAL_TOKEN_PEPPER: "a".repeat(64),
      ONBOARDING_SECRET: "a".repeat(64),
      S3_ACCESS_KEY_ID: "AKIDprod-not-the-dev-placeholder",
      S3_SECRET_ACCESS_KEY: "prod-secret-not-the-dev-placeholder",
      PUBLIC_APP_URL: "https://quote.example.com",
      WEB_APP_URL: "https://app.example.com",
      S3_FORCE_PATH_STYLE: "false",
      PLATFORM_API_URL: "https://platform.example.com",
      NOTIFY_PROVIDER: "webhook",
      NOTIFY_WEBHOOK_URL: "https://notify.example.com/send",
    } as const;
    expect(() => loadEnv({ ...productionBase, ASR_PROVIDER: "openai-compatible" })).toThrow(
      /ASR_BASE_URL/,
    );
  });
});
