import { ApiError } from "./api-client";

/**
 * 接口失败的统一分流。
 *
 * 为什么单独一层：以前任意一次请求失败都被当成「登录状态异常」，
 * 用户看到的是英文原文（`Failed to fetch`）加一个「重新登录」，
 * 网络抖动、服务端 500、没权限全被说成同一件事（WAN-383）。
 * 这里把错误分成网络 / 登录 / 权限 / 服务端 / 找不到 / 业务拒绝六类，
 * 各自给出中文说明与「下一步能点什么」，并且不透传英文原文。
 */

export type ApiFailureKind =
  | "network"
  | "auth"
  | "forbidden"
  | "not-found"
  | "server"
  | "rejected"
  | "unknown";

export interface ApiFailure {
  kind: ApiFailureKind;
  /** 一句话标题：发生了什么。 */
  title: string;
  /** 一句话说明 + 下一步该做什么。 */
  detail: string;
  /** 靠「重试」能不能解决。 */
  canRetry: boolean;
  /** 要不要提示重新登录。 */
  needsLogin: boolean;
}

/** 浏览器与小程序里网络层失败都是 TypeError，消息形态各端略有差异。 */
const NETWORK_PATTERNS: readonly RegExp[] = [
  /failed to fetch/i,
  /network\s?error/i,
  /network request failed/i,
  /load failed/i,
  /err_internet_disconnected/i,
  /econnrefused|econnreset|enotfound|etimedout/i,
  /connection (refused|reset|closed)/i,
];

const AUTH_CODES: ReadonlySet<string> = new Set([
  "UNAUTHENTICATED",
  "UNAUTHORIZED",
  "TOKEN_EXPIRED",
  "INVALID_TOKEN",
  "SESSION_EXPIRED",
  "AUTH_REQUIRED",
]);

const FORBIDDEN_CODES: ReadonlySet<string> = new Set([
  "FORBIDDEN",
  "PERMISSION_DENIED",
  "KERNEL_REJECTED",
  "CAPABILITY_DENIED",
]);

/** 看着像工程内部信息（堆栈、状态码、request id）的一律不给用户看。 */
function looksTechnical(text: string): boolean {
  if (text.length === 0) return true;
  if (/https?:\/\/|HTTP\s*\d{3}|request[\s_-]?id|at\s+\w+\s*\(|TypeError|ReferenceError/i.test(text)) {
    return true;
  }
  // 整段没有中文：多半是英文原文或内部标识。
  return !/[一-鿿]/.test(text);
}

/** 服务端给的中文说明可以直接用；英文 / 工程文案收成一句人话。 */
function safeServerMessage(message: string | undefined, fallback: string): string {
  const text = (message ?? "").trim();
  if (text.length === 0 || looksTechnical(text)) return fallback;
  return text.length <= 160 ? text : `${text.slice(0, 140)}…`;
}

/** 网络层失败的判定：TypeError / 已知消息 / 浏览器明确报告离线。 */
export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof ApiError) return false;
  if (typeof error === "object" && error !== null) {
    const name = (error as { name?: unknown }).name;
    const message = (error as { message?: unknown }).message;
    if (name === "TypeError" && typeof message === "string") {
      // fetch 的 TypeError 一定是传输层失败；其它 TypeError 仍按消息判断。
      if (NETWORK_PATTERNS.some((pattern) => pattern.test(message))) return true;
    }
    if (typeof message === "string" && NETWORK_PATTERNS.some((p) => p.test(message))) {
      return true;
    }
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return false;
}

/**
 * 把任意异常收敛成一份可展示的失败说明。
 *
 * `fallbackTitle` 给业务场景一个默认标题（例如「样品图墙不可用」），
 * 但网络 / 登录 / 权限 / 服务端四类有自己的固定说法，不被调用点覆盖。
 */
export function triageApiError(error: unknown, fallbackTitle = "操作没有完成"): ApiFailure {
  if (error instanceof ApiError) {
    if (error.status === 401 || AUTH_CODES.has(error.code)) {
      return {
        kind: "auth",
        title: "登录状态异常",
        detail: "登录已经失效或这个账号没有绑定公司。重新登录后可以继续刚才的操作。",
        canRetry: false,
        needsLogin: true,
      };
    }
    if (error.status === 403 || FORBIDDEN_CODES.has(error.code)) {
      return {
        kind: "forbidden",
        title: "当前账号没有权限",
        detail: "这项操作需要更高的权限。请让管理员开通，或交给有权限的同事处理。",
        canRetry: false,
        needsLogin: false,
      };
    }
    if (error.status === 404) {
      return {
        kind: "not-found",
        title: "没有找到这条数据",
        detail: "它可能已经被删除，或不在你的数据范围内。刷新列表后再看看。",
        canRetry: true,
        needsLogin: false,
      };
    }
    if (error.status >= 500) {
      return {
        kind: "server",
        title: "服务暂时不可用",
        detail: "服务端这次没有处理好，可以稍后重试。刚才填的内容还在，不会丢。",
        canRetry: true,
        needsLogin: false,
      };
    }
    return {
      kind: "rejected",
      title: fallbackTitle,
      detail: safeServerMessage(error.message, "服务端拒绝了这次请求，请调整后再试。"),
      canRetry: false,
      needsLogin: false,
    };
  }

  if (isNetworkFailure(error)) {
    return {
      kind: "network",
      title: "网络连接失败",
      detail: "没有连上服务器，可能是断网、代理挡了请求，或服务正在重启。恢复后点「重试」即可。",
      canRetry: true,
      needsLogin: false,
    };
  }

  return {
    kind: "unknown",
    title: fallbackTitle,
    detail: "这次没有成功，可以重试；如果一直失败，请把这条记录发给管理员排查。",
    canRetry: true,
    needsLogin: false,
  };
}
