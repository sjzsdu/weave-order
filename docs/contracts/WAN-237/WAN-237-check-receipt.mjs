import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const requiredCases = Object.freeze({
  "concurrency.integration.test.ts": [
    "CREATE_RACE", "CONFIRM_REPLAY", "CANCEL_REPLAY_RACE", "ROLLBACK",
  ],
  "workbench.integration.test.ts": ["PARTIAL_PROGRESS", "MULTI_UNIT", "LEGACY_PROJECTION"],
  "print.integration.test.ts": ["DEVICE_RACE", "BOX_FREEZE", "CONFIRMED_REPRINT"],
  "print.e2e.test.ts": ["API_PRINT_PARITY", "S0_AUTH"],
});

export function checkReceipt(receipt) {
  if (!Array.isArray(receipt?.testResults) || receipt.success !== true) {
    throw new Error("缺少 Vitest JSON 结果或 Vitest 报告运行失败");
  }
  const requiredFiles = Object.keys(requiredCases);
  if (receipt.testResults.length !== requiredFiles.length) {
    throw new Error("只接受指定四个测试文件的本轮报告");
  }
  const counts = {};
  for (const file of requiredFiles) {
    const matching = receipt.testResults.filter((entry) => {
      const name = String(entry?.name ?? "").replaceAll("\\", "/");
      return name === `test/${file}` || name === `apps/api/test/${file}`
        || name.endsWith(`/apps/api/test/${file}`);
    });
    if (matching.length !== 1) throw new Error(`${file} 缺失或重复`);
    const suite = matching[0];
    const results = suite.assertionResults;
    if (!Array.isArray(results) || results.length === 0) {
      throw new Error(`${file} 执行数为 0`);
    }
    if (suite.status !== "passed" || results.some((result) => result?.status !== "passed")) {
      throw new Error(`${file} 含测试失败、跳过、待办或未识别状态`);
    }
    for (const id of requiredCases[file]) {
      const marker = new RegExp(`(?:^|\\s)\\[WAN-237:${id}\\](?:\\s|$)`);
      if (results.filter((result) => marker.test(result.fullName ?? "")).length !== 1) {
        throw new Error(`${file} 缺失或重复用例 [WAN-237:${id}]`);
      }
    }
    counts[file] = results.length;
  }
  const executed = Object.values(counts).reduce((sum, n) => sum + n, 0);
  if (receipt.numTotalTests !== executed || receipt.numPassedTests !== executed
      || receipt.numFailedTests !== 0 || receipt.numPendingTests !== 0 || receipt.numTodoTests !== 0) {
    throw new Error("Vitest 汇总计数与逐文件断言不符");
  }
  return { executed, failed: 0, skipped: 0, files: counts };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error("用法：node WAN-237-check-receipt.mjs <本轮 Vitest JSON>");
    const { readFileSync } = await import("node:fs");
    const receipt = JSON.parse(readFileSync(process.argv[2], "utf8"));
    console.log(JSON.stringify(checkReceipt(receipt), null, 2));
  } catch (error) {
    console.error(`[WAN-237] ${error.message}`);
    process.exitCode = 1;
  }
}
