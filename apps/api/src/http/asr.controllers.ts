import { Body, Controller, Headers, HttpException, Inject, Post } from "@nestjs/common";
import { AsrTranscription, TranscribeAudioInput } from "@weave-order/schema";
import type { Kernel } from "../kernel";
import type { AsrGateway } from "../platform/asr";
import { AsrError } from "../platform/asr";
import { loadEnv } from "../platform/env";
import { rethrowHttp } from "./controllers";
import type { HumanActorService } from "./human-actor.service";
import { ASR_GATEWAY, HUMAN_ACTOR, KERNEL } from "./tokens";

/** ASR 失败码 → HTTP 状态：未配置是服务能力缺失，输入错才是 400。 */
const STATUS_BY_ASR_CODE: Record<AsrError["code"], number> = {
  ASR_NOT_CONFIGURED: 503,
  INVALID_AUDIO: 400,
  TIMEOUT: 504,
  PROVIDER_ERROR: 502,
};

/**
 * 语音转写 HTTP 面（移动端小程序 / App 录音）。
 *
 * 只做鉴权上下文、输入校验与错误映射；音频不落库、不进附件表，
 * 转写结果由移动端追加到输入框后再走普通发消息链路。
 */
@Controller("api/asr")
export class AsrController {
  constructor(
    @Inject(KERNEL) private readonly kernel: Kernel,
    @Inject(HUMAN_ACTOR) private readonly human: HumanActorService,
    @Inject(ASR_GATEWAY) private readonly asr: AsrGateway,
  ) {}

  @Post("transcriptions")
  async transcribe(@Body() body: unknown, @Headers("authorization") authorization?: string) {
    try {
      return await this.human.run(
        authorization,
        this.kernel,
        async () => {
          const env = loadEnv();
          const input = TranscribeAudioInput.parse(body);
          return AsrTranscription.parse(
            await this.asr.transcribe({
              bytes: decodeAudio(input.audioBase64, env.ASR_MAX_BYTES),
              mimeType: input.mimeType,
              language: input.language ?? env.ASR_LANGUAGE,
            }),
          );
        },
        { scope: "write" },
      );
    } catch (error) {
      if (error instanceof AsrError) {
        const status = STATUS_BY_ASR_CODE[error.code];
        throw new HttpException(
          {
            error: { code: error.code, message: error.message },
            message: error.message,
            statusCode: status,
          },
          status,
        );
      }
      rethrowHttp(error);
    }
  }
}

/** 标准 base64（移动端 readFileSync 的 encodings 输出）解码 + 体积上限。 */
function decodeAudio(base64: string, maxBytes: number): Buffer {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) {
    throw new AsrError("INVALID_AUDIO", "录音不是合法的 base64");
  }
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0) throw new AsrError("INVALID_AUDIO", "录音内容为空");
  if (bytes.length > maxBytes) {
    throw new AsrError(
      "INVALID_AUDIO",
      `录音超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限，请缩短后重试`,
    );
  }
  return bytes;
}
