/**
 * CI 守卫：数据库依赖用例必须真的跑过（WAN-320）。
 *
 * 背景与 WAN-102 的打印用例守卫同源：把 `ctx.skip()` 换成 CI 下显式失败还不够——
 * 文件被过滤掉、用例被 `skipIf` 挂起、或者有人又加回静默跳过，`vitest` 仍然退出 0。
 * 这里读 `--outputFile.json` 报告，对已接入的文件断言「执行数 ≥ 阈值且 skipped = 0」。
 *
 * 本地离线（没有 `CI=true`）不做判定：数据库不可用时离线全绿是允许的。
 * 变异自查可用 `DB_TEST_GUARD=true` 强制开启守卫（只读，不会削弱 CI 判定）。
 *
 * 用法：node scripts/assert-db-tests.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** 已接入共享探测的文件与最小执行数（用当前真实执行数作下限，只允许涨不允许跌）。 */
export const REQUIRED = [
  {
    label: "@weave-order/api",
    report: "apps/api/test-results/vitest.json",
    files: [
      { name: "kernel.integration.test.ts", minExecuted: 12 },
      { name: "tenancy.integration.test.ts", minExecuted: 5 },
      { name: "authz-matrix.integration.test.ts", minExecuted: 46 },
      { name: "receivable-idempotency.e2e.test.ts", minExecuted: 3 },
      { name: "share-delivery.integration.test.ts", minExecuted: 14 },
      // WAN-323：三条最关键写路径在 weave_app（NOBYPASSRLS）受限角色下的回归。
      // 并发唯一写、跨租户 404、权限分支都只在真实 PG + RLS 上成立；缺库或
      // 被过滤掉时报告看起来一样绿，所以这里按当前执行数设下限（只允许涨）。
      // WAN-369：补收件箱读接口（自己的行 / 别人的行不可见 / PENDING 不进 / limit 400），
      // 实测 21。
      { name: "messages-handle.integration.test.ts", minExecuted: 21 },
      { name: "print.discrepancy-lock.integration.test.ts", minExecuted: 14 },
      { name: "share-revoke-atomicity.integration.test.ts", minExecuted: 7 },
      // WAN-328：能力闸的 HTTP 面（真凭据 → membership → 租户会话 → 内核）。
      // 403 只要被漏跑，这道闸是否真的拦住越权就没人知道，所以按实际执行数设下限。
      { name: "share-revoke-http.integration.test.ts", minExecuted: 4 },
      // WAN-347：设置写入口的内核错误映射（403 不是 500）与零写入。
      // 映射一漏就退回 Nest 默认 500，而「拒绝成立」的假绿正是这条用例要挡住的东西。
      { name: "settings-write-http.integration.test.ts", minExecuted: 6 },
      // WAN-343：「锁订单 → 校验可建量」同事务。并发 60 + 60 只允许一笔占用成功
      // （C-002 规则 5），这条性质只在真实 PG 的行锁上成立。
      { name: "order-shipment-create-lock.integration.test.ts", minExecuted: 3 },
      // WAN-358：能力闸的两类写入方口径（人+能力 / Agent 可写+能力）。
      // 「带 OWNER role 的 AGENT 被拒」与「无 role 的寄样智能体仍能写样品」
      // 是一对反向断言：任一侧被漏跑，闸要么太松要么把自动流水线打挂。
      // 两个维度（owner 连接 + weave_app 受限角色）都在同一个文件里，按实际执行数设下限。
      // WAN-355：其余 7 处「只判 role」写闸 + print-templates 的第三种写法也收编进来，
      // 8 个入口 × 2 个维度 + 人文案/正向路径 + 结构断言，下限随实测执行数上调。
      // WAN-361：导入旁路（批次带样品按 `sample.write` 判能力 + `resetExisting` 的人闸）。
      // 四个越权角色 × 两个连接维度的拒绝、三个正向角色、混合批次零写入、重置正反向，
      // 按实测执行数把下限从 36 提到 46。
      // WAN-366：客户侧删重导（5 个越权角色 × 2 维度 + OWNER 正反向）与 weave_app
      // 维度下 OWNER / SAMPLE_ADMIN 的导入样品正向补齐，按实测执行数 51 上调。
      // WAN-368：登记回款补 `payment.record` 能力键（VIEWER / SALES / MERCHANDISER /
      // SAMPLE_ADMIN / AGENT × 2 维度拒绝 + OWNER·MANAGER·FINANCE 正向），实测 55。
      // WAN-363：结构断言改成「文件 + 符号 + 次数」白名单（+2），新增 VIEWER 确认报价
      // 用例（+1），按实测执行数 58 上调。
      { name: "capability-gate.integration.test.ts", minExecuted: 58 },
      // WAN-357：报价 agent 的坏 body 400 + 本租户零报价（真凭据 HTTP 面）。
      { name: "quote-agent-http.integration.test.ts", minExecuted: 1 },
      // WAN-424：待关注摘要的未结/逾期口径、OWN 数据范围，以及驳回行的
      // 真实单号 + 审计 note。无库时这些例会 skip，CI 必须真正执行。
      { name: "receivable-attention.integration.test.ts", minExecuted: 3 },
      // WAN-443：挖掘关键词配置的读写往返 / 空与超限校验 / 租户隔离 / 能力闸。
      // 「未配置 = 空数组」是前端弹配置面板的唯一依据，漏跑就退化成假绿。
      { name: "opportunity-mining-config.integration.test.ts", minExecuted: 5 },
    ],
  },
  {
    label: "@weave-order/platform-api",
    report: "apps/platform-api/test-results/vitest.json",
    files: [
      { name: "control-plane.integration.test.ts", minExecuted: 11 },
      { name: "pricing-bootstrap.integration.test.ts", minExecuted: 6 },
      { name: "feature-flags.integration.test.ts", minExecuted: 4 },
    ],
  },
];

const SKIPPED_STATUSES = new Set(["pending", "skipped", "todo"]);

function executedCount(result) {
  return (result.assertionResults ?? []).filter(
    (assertion) => assertion.status === "passed" || assertion.status === "failed",
  ).length;
}

function skippedCount(result) {
  return (result.assertionResults ?? []).filter((assertion) =>
    SKIPPED_STATUSES.has(String(assertion.status)),
  ).length;
}

/**
 * 纯函数便于单测：`readReport(path)` 返回已解析的 vitest JSON。
 */
export function evaluateReports({ readReport, requirements = REQUIRED, isCi, log = console.log }) {
  if (!isCi) {
    log("[db-test-guard] 非 CI 环境，跳过执行数守卫（本地离线允许跳过）。");
    return { ok: true, errors: [], totalExecuted: 0 };
  }

  const errors = [];
  let totalExecuted = 0;

  for (const group of requirements) {
    let report;
    try {
      report = readReport(group.report);
    } catch (error) {
      errors.push(
        `读不到 ${group.label} 的测试报告 ${group.report}（${
          error instanceof Error ? error.message : String(error)
        }）：数据库依赖用例没有被验证。`,
      );
      continue;
    }

    const results = report.testResults ?? [];
    for (const requirement of group.files) {
      const found = results.find(
        (result) => path.basename(String(result.name ?? "")) === requirement.name,
      );
      if (!found) {
        errors.push(`${group.label} 报告里缺少 ${requirement.name}：该文件没有被收集。`);
        continue;
      }

      const executed = executedCount(found);
      const skipped = skippedCount(found);
      totalExecuted += executed;
      log(
        `[db-test-guard] ${group.label}/${requirement.name}: ` +
          `${executed} executed, ${skipped} skipped（下限 ${requirement.minExecuted}）`,
      );

      if (executed < requirement.minExecuted) {
        errors.push(
          `${group.label}/${requirement.name} 执行数 ${executed} < ${requirement.minExecuted}：` +
            "数据库依赖用例被跳过或未收集，CI 门禁退化成什么都没验证。",
        );
      }
      if (skipped > 0) {
        errors.push(
          `${group.label}/${requirement.name} 有 ${skipped} 条被跳过：CI 下数据库依赖用例不允许静默 skip。`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors, totalExecuted };
}

function isMainModule() {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isMainModule()) {
  const guardEnabled = process.env.CI === "true" || process.env.DB_TEST_GUARD === "true";
  const result = evaluateReports({
    isCi: guardEnabled,
    readReport: (reportPath) => JSON.parse(readFileSync(reportPath, "utf8")),
  });

  if (!result.ok) {
    for (const error of result.errors) console.error(`[db-test-guard] ${error}`);
    process.exit(1);
  }
  if (guardEnabled) {
    console.log(`[db-test-guard] OK：${result.totalExecuted} 条数据库依赖用例执行，0 条跳过。`);
  }
}
