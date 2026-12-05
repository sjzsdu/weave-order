import { ApiError } from "@weave-order/core";

/**
 * 发货写请求失败 → 页面要做的动作。
 *
 * 契约（C-002「失败语义」）把三类失败分得很清楚，端上不能一律弹「操作失败」：
 *
 * - `409`：快照过期 / 状态已变 —— 必须重读最新数量再让用户按新可建量调整，
 *   本地硬猜一个数字只会写第二次错误请求；
 * - `403`：无权限 —— 服务端没有执行任何写，页面只提示，不刷新、不重试；
 * - `422`：入参合法但业务规则不接受（超可建量、差异未核对、缺地址等）——
 *   页面提示服务端原文，同时重读快照回到真实状态。
 *
 * 映射集中在一处，发货车间的四个动作（建箱 / 拣货 / 复核 / 确认）共用，
 * 避免每个按钮各写一套状态码分支。
 */

export type ShipmentFailureKind = "conflict" | "forbidden" | "rejected" | "offline" | "unknown";

export interface ShipmentWriteFailure {
  kind: ShipmentFailureKind;
  /** 给用户看的一句话；业务拒绝用服务端原文（它带上了最新数量）。 */
  message: string;
  /** 是否应重读发货单 / 订单快照（409 与 422 都是「你手上的数字旧了」）。 */
  reload: boolean;
}

const CONFLICT_MESSAGE = "数量或状态已变化：已重新读取最新可建量，请按新数字调整后再提交";
const FORBIDDEN_MESSAGE = "当前角色没有发货写权限，本次操作未执行";

export function shipmentWriteFailure(error: unknown): ShipmentWriteFailure {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return { kind: "conflict", message: CONFLICT_MESSAGE, reload: true };
    }
    if (error.status === 403) {
      return { kind: "forbidden", message: FORBIDDEN_MESSAGE, reload: false };
    }
    if (error.status === 400 || error.status === 422) {
      return { kind: "rejected", message: error.message, reload: true };
    }
    return { kind: "unknown", message: error.message, reload: true };
  }
  if (error instanceof TypeError) {
    return { kind: "offline", message: "网络不可用，本次操作没有提交成功", reload: false };
  }
  const message = error instanceof Error ? error.message : "发货操作失败，请重试";
  return { kind: "unknown", message, reload: true };
}
