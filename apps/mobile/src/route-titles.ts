/**
 * 五个 tab 的标题唯一事实来源。
 *
 * `routes.ts` 的 tab 定义、`app.config.ts` 的 tabBar 文案、各 tab 页的
 * `index.config.ts` 都从这里取，避免「待办 / 今日」「开报价 / 报价」各写一份。
 * 这里刻意不 import 任何运行时模块：Taro 在 Node 里单独编译 *.config.ts，
 * 拉进 Taro runtime 会让配置构建变脆。
 */
export const TAB_TITLES = {
  today: "待办",
  customers: "客户",
  quote: "开报价",
  samples: "样品",
  more: "我的",
} as const;
