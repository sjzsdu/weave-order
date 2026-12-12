import { TOOL_INDEX } from "@weave-order/schema";

/**
 * 工具键的用户语言（WAN-404 F01）。
 *
 * 确认卡与工具轨迹里的 `sample.addImage` 是内部标识，不是给用户看的操作名。
 * 工具目录已经带业务标签，这里只做查找；查不到时给一句人话，
 * 绝不把原始 key 摆到生产界面上。
 */
export function agentToolLabel(toolKey: string): string {
  return TOOL_INDEX.get(toolKey)?.label ?? "请确认一项操作";
}
