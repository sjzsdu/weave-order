import type { AsrTranscription } from "@weave-order/schema";
import type { Env } from "./env";
import { isPlaceholderLlmKey } from "./env";

/**
 * 无状态语音转写（ASR）调用层。
 *
 * 与 OCR 同一分层原则：外部、慢、会失败的资源只在这一层出现；
 * 未配置真实网关时返回显式的 `ASR_NOT_CONFIGURED`，绝不把空文本当成功。
 */
export type AsrFailureCode = "ASR_NOT_CONFIGURED" | "INVALID_AUDIO" | "TIMEOUT" | "PROVIDER_ERROR";

export class AsrError extends Error {
  constructor(
    readonly code: AsrFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "AsrError";
  }
}

export interface AsrTranscribeRequest {
  bytes: Buffer;
  mimeType: string;
  language?: string;
}

export interface AsrGateway {
  readonly name: string;
  /** 未配置时为 false，调用方可以据此在发送前就提示「改用文字」。 */
  readonly available: boolean;
  transcribe(input: AsrTranscribeRequest): Promise<AsrTranscription>;
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/webm": "webm",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
};

/** 未配置 key / 地址时的显式不可用实现。 */
export class DisabledAsrGateway implements AsrGateway {
  readonly name = "disabled";
  readonly available = false;

  constructor(private readonly reason = "语音转写未配置") {}

  transcribe(_input: AsrTranscribeRequest): Promise<AsrTranscription> {
    return Promise.reject(new AsrError("ASR_NOT_CONFIGURED", this.reason));
  }
}

export interface OpenAiCompatibleAsrOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** 测试注入点；缺省用全局 fetch。 */
  fetchImpl?: typeof fetch;
}

/**
 * OpenAI 兼容 `/audio/transcriptions` 实现。
 *
 * 请求体是 multipart/form-data：`file` + `model` + 可选 `language`。
 * 与 OCR 的 chat/completions 不同，这里不能把音频塞进 JSON base64 再发给网关。
 */
export class OpenAiCompatibleAsrGateway implements AsrGateway {
  readonly name: string;
  readonly available = true;

  constructor(private readonly options: OpenAiCompatibleAsrOptions) {
    this.name = `openai-compatible:${options.model}`;
  }

  async transcribe(input: AsrTranscribeRequest): Promise<AsrTranscription> {
    if (input.bytes.length === 0) {
      throw new AsrError("INVALID_AUDIO", "录音内容为空");
    }
    const form = new FormData();
    form.append("model", this.options.model);
    if (input.language) form.append("language", input.language);
    const extension = EXTENSION_BY_MIME[input.mimeType] ?? "mp3";
    form.append(
      "file",
      new Blob([new Uint8Array(input.bytes)], { type: input.mimeType }),
      `voice.${extension}`,
    );

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const fetchImpl = this.options.fetchImpl ?? fetch;
      let response: Response;
      try {
        response = await fetchImpl(
          `${this.options.baseUrl.replace(/\/$/, "")}/audio/transcriptions`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${this.options.apiKey}` },
            body: form,
            signal: controller.signal,
          },
        );
      } catch (error) {
        throw this.mapError(error);
      }
      const raw = await response.text();
      if (!response.ok) {
        throw new AsrError(
          "PROVIDER_ERROR",
          `语音转写失败（HTTP ${response.status}）：${raw.slice(0, 200)}`,
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new AsrError("PROVIDER_ERROR", "语音转写网关返回了非 JSON 响应");
      }
      const text = (body as { text?: unknown }).text;
      if (typeof text !== "string") {
        // 网关换了字段名或返回了错误对象：明确失败，不把 undefined 当空转写。
        throw new AsrError("PROVIDER_ERROR", "语音转写网关响应缺少 text 字段");
      }
      return { text: text.trim(), provider: this.name };
    } finally {
      clearTimeout(timer);
    }
  }

  private mapError(error: unknown): AsrError {
    if (error instanceof AsrError) return error;
    const message = error instanceof Error ? error.message : String(error);
    if (/abort|timeout|timed?\s?out/i.test(message)) {
      return new AsrError("TIMEOUT", "语音转写超时，请重试或改用文字");
    }
    return new AsrError("PROVIDER_ERROR", `语音转写调用失败：${message.slice(0, 200)}`);
  }
}

export function createAsrGatewayFromEnv(env: Env): AsrGateway {
  if (env.ASR_PROVIDER === "disabled") {
    return new DisabledAsrGateway(
      "语音转写未启用：请设置 ASR_PROVIDER=openai-compatible 与网关地址 / 令牌 / 模型",
    );
  }
  const apiKey = env.ASR_API_KEY ?? "";
  if (!env.ASR_BASE_URL || !env.ASR_MODEL || isPlaceholderLlmKey(apiKey)) {
    return new DisabledAsrGateway(
      "语音转写缺少 ASR_BASE_URL / ASR_API_KEY / ASR_MODEL，暂时无法转写",
    );
  }
  return new OpenAiCompatibleAsrGateway({
    baseUrl: env.ASR_BASE_URL,
    apiKey,
    model: env.ASR_MODEL,
    timeoutMs: env.ASR_TIMEOUT_MS,
  });
}
