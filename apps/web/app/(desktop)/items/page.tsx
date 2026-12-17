import { redirect } from "next/navigation";

/**
 * 事项入口已移除（WAN-421）：旧链接统一 307 回工作台，不再 404。
 * 事项的数据模型、API 与 item.write 能力保留，只读存档如需另立 issue。
 */
export default function ItemsPage() {
  redirect("/workbench");
}
