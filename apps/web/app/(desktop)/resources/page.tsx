import { ResourceOverview } from "@/resource-overview";

export const dynamic = "force-dynamic";

/** 资源首页（s-009）：统计、分布与草稿确认由 ResourceOverview 统一渲染，明细仍由客户、样品和模板页承担。 */
export default function ResourcesPage() {
  return <ResourceOverview />;
}
