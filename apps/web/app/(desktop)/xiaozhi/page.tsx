"use client";

import { XiaozhiPanel } from "@/xiaozhi-panel";

/**
 * 小织面板页（`/xiaozhi`）。
 *
 * 与 `/inbound` 彻底分开：这里是对话面（状态、记录、开口处），
 * `/inbound` 是统一输入的整页兜底（老深链继续指向它，不会 404）。
 */
export default function XiaozhiPage() {
  return <XiaozhiPanel />;
}
