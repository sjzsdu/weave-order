import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateReports, REQUIRED } from "./assert-db-tests.mjs";

const noop = () => {};

function reportEntry(name, statuses) {
  return {
    name: `test/${name}`,
    assertionResults: statuses.map((status) => ({ status })),
  };
}

/** 按 REQUIRED 的阈值造一份全部通过的完整报告。 */
function fullReports(overrides = {}) {
  const reports = new Map();
  for (const group of REQUIRED) {
    const entries = group.files.map((file) => {
      const key = `${group.label}/${file.name}`;
      const statuses = overrides[key] ?? Array.from({ length: file.minExecuted }, () => "passed");
      return reportEntry(file.name, statuses);
    });
    reports.set(group.report, { testResults: entries });
  }
  return reports;
}

const readReports = (reports) => (reportPath) => {
  if (!reports.has(reportPath)) throw new Error("ENOENT");
  return reports.get(reportPath);
};

describe("数据库依赖用例执行数守卫", () => {
  it("非 CI 环境不做判定（本地离线允许跳过）", () => {
    const result = evaluateReports({
      isCi: false,
      readReport: readReports(new Map()),
      log: noop,
    });
    assert.equal(result.ok, true);
  });

  it("CI 下全部执行、0 跳过时通过", () => {
    const result = evaluateReports({
      isCi: true,
      readReport: readReports(fullReports()),
      log: noop,
    });
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.ok(result.totalExecuted >= 98);
  });

  it("CI 下数据库依赖用例全部跳过时构红", () => {
    const reports = fullReports(
      Object.fromEntries(
        REQUIRED.flatMap((group) =>
          group.files.map((file) => [
            `${group.label}/${file.name}`,
            Array.from({ length: file.minExecuted }, () => "skipped"),
          ]),
        ),
      ),
    );
    const result = evaluateReports({ isCi: true, readReport: readReports(reports), log: noop });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /执行数 0 </);
    assert.match(result.errors.join("\n"), /被跳过/);
  });

  it("CI 下低于阈值或存在跳过都构红", () => {
    const reports = fullReports({
      "@weave-order/api/kernel.integration.test.ts": [
        ...Array.from({ length: 11 }, () => "passed"),
        "skipped",
      ],
    });
    const result = evaluateReports({ isCi: true, readReport: readReports(reports), log: noop });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /kernel\.integration\.test\.ts 执行数 11 < 12/);
    assert.match(result.errors.join("\n"), /有 1 条被跳过/);
  });

  it("CI 下报告缺失或文件未收集都构红", () => {
    const result = evaluateReports({
      isCi: true,
      readReport: readReports(new Map()),
      log: noop,
    });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /读不到 @weave-order\/api/);

    const missingFile = new Map([["apps/api/test-results/vitest.json", { testResults: [] }]]);
    const missing = evaluateReports({
      isCi: true,
      readReport: readReports(missingFile),
      log: noop,
    });
    assert.equal(missing.ok, false);
    assert.match(missing.errors.join("\n"), /缺少 kernel\.integration\.test\.ts/);
  });
});
