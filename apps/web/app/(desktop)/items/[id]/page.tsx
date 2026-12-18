import { redirect } from "next/navigation";

/**
 * 事项详情页已移除（WAN-421）：/items/<id> 与列表页一样 307 回工作台，
 * 旧分享链接不会失效。事项数据与 API 保留。
 */
export default function ItemDetailPage() {
  redirect("/workbench");
}
