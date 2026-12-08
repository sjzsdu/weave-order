import { z } from "zod";

/**
 * 语音转写（ASR）契约。
 *
 * 移动端只上传录音字节，不自行编造文字；服务端未配置真实网关时显式失败，
 * 由调用方提示改用文字，而不是返回空字符串伪装成功。
 */

/** 允许的录音容器；与 `Taro RecorderManager` 的 mp3 输出及浏览器 webm 对齐。 */
export const AsrAudioMimeType = z.enum([
  "audio/mpeg",
  "audio/mp3",
  "audio/webm",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/m4a",
  "audio/aac",
  "audio/ogg",
]);
export type AsrAudioMimeType = z.infer<typeof AsrAudioMimeType>;

/**
 * 转写入参：base64 直接在 JSON 里传一段录音。
 *
 * 单段录音有体积上限（服务端按 `ASR_MAX_BYTES` 再校验一次），
 * 这里用字符串长度先挡住明显超限的请求，避免无意义的 JSON 解析与内存占用。
 */
export const TranscribeAudioInput = z
  .object({
    audioBase64: z.string().trim().min(1).max(8_000_000),
    mimeType: AsrAudioMimeType,
    language: z.string().trim().min(1).max(16).optional(),
  })
  .strict();
export type TranscribeAudioInput = z.infer<typeof TranscribeAudioInput>;

export const AsrTranscription = z
  .object({
    /** 转写文本；静音或没听清时可以为空串，调用方不得据此伪造内容。 */
    text: z.string(),
    /** 实际使用的网关实现名，便于排查「到底有没有真的接上」。 */
    provider: z.string().min(1).max(128),
  })
  .strict();
export type AsrTranscription = z.infer<typeof AsrTranscription>;
