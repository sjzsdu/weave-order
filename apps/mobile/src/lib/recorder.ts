import { useEffect, useRef, useState } from "react";
import Taro from "@tarojs/taro";
import { IS_H5, IS_WEAPP, api } from "./runtime";

/**
 * 语音批注：现场手上有布，长按说话。
 * - H5：MediaRecorder 录音 + Web Speech 实时转写（可用时）；
 * - 小程序：Taro RecorderManager 录音，停止后上传服务端 ASR 转写；
 *   服务端未配置网关时显式失败，端上提示改用文字，不伪造文本；
 * - App：原生录音模块未接入时退化为文字。
 */

interface SpeechResultAlternative {
  transcript: string;
}
interface SpeechResult {
  isFinal: boolean;
  0: SpeechResultAlternative;
  length: number;
}
interface SpeechResultEvent {
  resultIndex: number;
  results: { length: number; [index: number]: SpeechResult };
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: unknown) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
}
type SpeechWindow = Window & {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
};

export interface VoiceNoteState {
  available: boolean;
  recording: boolean;
  transcribing: boolean;
  seconds: number;
  audioPath: string | null;
  transcript: string;
  error: string | null;
  start(): Promise<void>;
  stop(): void;
  reset(): void;
}

/** 小程序录音文件 → base64；Taro 的类型把 encoding 收窄了，这里按实际 API 取。 */
interface TaroFileSystem {
  readFileSync(path: string, encoding: "base64"): string | ArrayBuffer;
}

function readAudioBase64(path: string): string {
  const fileSystem = (
    Taro as unknown as { getFileSystemManager?: () => TaroFileSystem }
  ).getFileSystemManager?.();
  if (!fileSystem) throw new Error("当前端不支持读取录音文件");
  const base64 = fileSystem.readFileSync(path, "base64");
  if (typeof base64 !== "string" || base64.length === 0) throw new Error("录音读取失败");
  return base64;
}

export function useVoiceNote(): VoiceNoteState {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audioPath, setAudioPath] = useState<string | null>(null);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const mediaRecorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const manager = useRef<ReturnType<typeof Taro.getRecorderManager> | null>(null);

  useEffect(() => {
    if (!IS_WEAPP) return;
    const recorder = Taro.getRecorderManager();
    manager.current = recorder;
    recorder.onStop((result) => {
      setAudioPath(result.tempFilePath);
      setRecording(false);
      // 录音落到临时文件后才转写；失败时保留录音并明确提示，不写占位文本。
      const path = result.tempFilePath;
      if (!path) return;
      setTranscribing(true);
      setError(null);
      void api
        .transcribeAudio({ audioBase64: readAudioBase64(path), mimeType: "audio/mpeg" })
        .then((result) => {
          const text = result.text.trim();
          if (text) {
            setTranscript((current) => (current ? `${current} ${text}` : text));
          } else {
            setError("没有听清，请再说一次或改用文字");
          }
        })
        .catch((cause: unknown) => {
          setError(
            cause instanceof Error && cause.message ? cause.message : "语音转写失败，请改用文字",
          );
        })
        .finally(() => setTranscribing(false));
    });
    recorder.onError(() => {
      setError("录音失败，可改用文字批注");
      setRecording(false);
    });
    return () => {
      recorder.stop();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (timer.current) clearInterval(timer.current);
      mediaRecorder.current?.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
      recognition.current?.abort();
    };
  }, []);

  const startTimer = () => {
    setSeconds(0);
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(() => setSeconds((value) => value + 1), 1000);
  };

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };

  const available = IS_H5 || IS_WEAPP;

  const start = async (): Promise<void> => {
    setError(null);
    if (!available) {
      setError("当前端请用文字批注（App 录音模块待接入）");
      return;
    }
    try {
      if (IS_WEAPP) {
        manager.current?.start({ duration: 60_000, format: "mp3", sampleRate: 16_000 });
      } else {
        const speechWindow = window as SpeechWindow;
        const Ctor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
        if (Ctor) {
          const instance = new Ctor();
          instance.lang = "zh-CN";
          instance.continuous = true;
          instance.interimResults = true;
          instance.onresult = (event) => {
            let text = "";
            for (let index = event.resultIndex; index < event.results.length; index += 1) {
              text += event.results[index]?.[0]?.transcript ?? "";
            }
            if (text) setTranscript(text);
          };
          instance.onerror = () => undefined;
          instance.start();
          recognition.current = instance;
        }
        const media = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.current = media;
        chunks.current = [];
        const recorder = new MediaRecorder(media);
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) chunks.current.push(event.data);
        };
        recorder.onstop = () => {
          const blob = new Blob(chunks.current, { type: "audio/webm" });
          setAudioPath(URL.createObjectURL(blob));
          media.getTracks().forEach((track) => track.stop());
        };
        recorder.start();
        mediaRecorder.current = recorder;
      }
      setRecording(true);
      startTimer();
    } catch {
      setError("没有麦克风权限，可改用文字批注");
      setRecording(false);
    }
  };

  const stop = (): void => {
    stopTimer();
    setRecording(false);
    if (IS_WEAPP) {
      manager.current?.stop();
      return;
    }
    mediaRecorder.current?.stop();
    mediaRecorder.current = null;
    recognition.current?.stop();
    recognition.current = null;
  };

  const reset = (): void => {
    stop();
    setSeconds(0);
    setAudioPath(null);
    setTranscript("");
    setError(null);
  };

  return {
    available,
    recording,
    transcribing,
    seconds,
    audioPath,
    transcript,
    error,
    start,
    stop,
    reset,
  };
}
