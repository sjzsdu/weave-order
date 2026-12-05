/**
 * CI 守卫：客户留言投递用例必须真的跑过（WAN-322）。
 *
 * `vitest run --outputFile.json=...` 会写出每个测试文件的断言结果；这里断言
 * `share-delivery.*` 用例「执行数 > 0 且没有 skip」。
 *
 * 为什么要这层：这个文件里每一条性质都只成立在真实 PostgreSQL 上（行锁、租约、
 * `ON CONFLICT`、RLS、RESTRICT 外键）。缺库时它们曾经全部 `ctx.skip()`，
 * 整份报告 11 skipped + exit 0，而 CI 里正是「迁移没跑成」最难被发现的时刻。
 * 只在用例里把 skip 换成抛错还不够：文件被过滤掉、收集不到、改名挪走时，
 * 报告同样「看起来绿」——那一步由本守卫兜住。
 *
 * 用法：tsx scripts/assert-share-delivery-tests.ts test-results/vitest.json
 */
import { readFileSync } from "node:fs";
import path from "node:path";

interface AssertionResult {
  status?: string;
  fullName?: string;
  title?: string;
}

interface TestResult {
  name?: string;
  assertionResults?: AssertionResult[];
}

interface VitestJson {
  testResults?: TestResult[];
}

function fail(message: string): never {
  console.error(`[share-delivery-test-guard] ${message}`);
  process.exit(1);
}

const reportPath = process.argv[2] ?? "test-results/vitest.json";
let report: VitestJson;
try {
  report = JSON.parse(readFileSync(reportPath, "utf8")) as VitestJson;
} catch (error) {
  fail(
    `读不到测试报告 ${reportPath}（${error instanceof Error ? error.message : String(error)}）。` +
      "请先运行 pnpm test（会生成 --outputFile.json 报告）。",
  );
}

const deliveryFiles = (report.testResults ?? []).filter((result) => {
  const base = path.basename(String(result.name ?? ""));
  return base.startsWith("share-delivery.") && base.endsWith(".test.ts");
});

if (deliveryFiles.length === 0) {
  fail("测试报告里没有任何 share-delivery.* 用例：客户留言投递链路实际未被验证。");
}

const executed = (result: TestResult) =>
  (result.assertionResults ?? []).filter(
    (assertion) => assertion.status === "passed" || assertion.status === "failed",
  ).length;
const skipped = (result: TestResult) =>
  (result.assertionResults ?? []).filter((assertion) =>
    ["pending", "skipped", "todo"].includes(String(assertion.status)),
  ).length;

// 逐文件汇总，报告里能看到「哪个文件没跑」。
for (const result of deliveryFiles) {
  console.log(
    `[share-delivery-test-guard] ${path.basename(String(result.name))}: ` +
      `${executed(result)} executed, ${skipped(result)} skipped`,
  );
}

const totalExecuted = deliveryFiles.reduce((sum, result) => sum + executed(result), 0);
const totalSkipped = deliveryFiles.reduce((sum, result) => sum + skipped(result), 0);

if (totalExecuted === 0) {
  fail("share-delivery 用例执行数为 0（全部被跳过或未收集）：投递链路没有被验证。");
}
if (totalSkipped > 0) {
  fail(
    `share-delivery 用例有 ${totalSkipped} 条被跳过：投递链路的性质只成立在真实数据库上，` +
      "缺库必须显式失败，不允许静默跳过。",
  );
}

// 真连 PG 的集成文件必须实际执行（重命名/挪走也不能让守卫失去目标）。
const integration = deliveryFiles.find(
  (result) => path.basename(String(result.name ?? "")) === "share-delivery.integration.test.ts",
);
if (!integration) {
  fail("测试报告里缺少 share-delivery.integration.test.ts：投递主链路没有被执行。");
}
if (executed(integration) === 0) {
  fail("share-delivery.integration.test.ts 执行数为 0：投递主链路没有被验证。");
}

// 并发领取与租约是 WAN-322 的核心回归点：用例被删掉也必须构红，而不是「少跑一条」。
const requiredTitles = ["并发双消费者领取同一批 PENDING 行", "领取写下租约"];
for (const title of requiredTitles) {
  const found = (integration.assertionResults ?? []).find((assertion) =>
    String(assertion.fullName ?? assertion.title ?? "").includes(title),
  );
  if (!found) fail(`测试报告里缺少用例「${title}」：并发领取/租约的回归点被删掉了。`);
  if (found.status !== "passed" && found.status !== "failed") {
    fail(`用例「${title}」没有真正执行（status=${String(found.status)}）。`);
  }
}

console.log(
  `[share-delivery-test-guard] OK：${totalExecuted} 条 share-delivery 用例执行，0 条跳过。`,
);
