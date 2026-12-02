import { describe, expect, it } from "vitest";
import { cleanupAuditInjection, runProcess, testSource } from "../scripts/test-resource";
import { mergeReports } from "../scripts/run-tests";

const env = {
  AUTHZ_TEST_DISPOSABLE: "1",
  DATABASE_URL: "postgres://owner@127.0.0.1:59999/shared",
  APP_DATABASE_URL: "postgres://weave_app@127.0.0.1:59999/shared",
  LEDGER_TEST_ADMIN_URL: "postgres://owner@127.0.0.1:59999/postgres",
};
describe("explicit test resources", () => {
  it("rejects missing admin, missing opt-in, mismatched target, or nonlocal cluster before I/O", () => {
    expect(testSource(env).adminUrl).toContain("/postgres");
    for (const patch of [
      { LEDGER_TEST_ADMIN_URL: undefined },
      { AUTHZ_TEST_DISPOSABLE: undefined },
      { APP_DATABASE_URL: "postgres://weave_app@127.0.0.1:59998/shared" },
      { LEDGER_TEST_ADMIN_URL: "postgres://owner@remote.test:59999/postgres" },
    ]) {
      expect(() => testSource({ ...env, ...patch })).toThrow();
    }
  });
  it("still attempts function cleanup after trigger cleanup fails, and reports failure", async () => {
    const attempts: string[] = [];
    await expect(
      cleanupAuditInjection((sql) => {
        attempts.push(sql);
        return attempts.length === 1
          ? Promise.reject(new Error("fixture cleanup error"))
          : Promise.resolve();
      }),
    ).rejects.toThrow("Private audit fault cleanup failed");
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toContain("DROP FUNCTION");
  });
  it("merges original assertions and rejects a missing/filtered ledger report", () => {
    const normal = { success: true, testResults: [], numTotalTests: 1 };
    const ledger = {
      success: true,
      numTotalTests: 146,
      testResults: [
        {
          name: "/test/ledger-authorization.integration.test.ts",
          status: "passed",
          assertionResults: Array.from({ length: 146 }, () => ({ status: "passed" })),
        },
      ],
    };
    expect(mergeReports(normal, ledger).numTotalTests).toBe(147);
    expect(() => mergeReports(normal, { success: true, testResults: [] })).toThrow();
    expect(() =>
      mergeReports(normal, {
        ...ledger,
        testResults: [{ ...ledger.testResults[0]!, assertionResults: [{ status: "skipped" }] }],
      }),
    ).toThrow();
    expect(mergeReports(normal, { ...ledger, success: false }).success).toBe(false);
  });
  it("nonzero exit, cancellation and deadline cannot become success", async () => {
    const options = { cwd: process.cwd(), env: process.env, quiet: true };
    expect((await runProcess(process.execPath, ["-e", "process.exit(7)"], options)).code).toBe(7);
    const result = await runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      ...options,
      timeoutMs: 30,
    });
    expect(result).toMatchObject({ code: 1, timedOut: true });
    const controller = new AbortController();
    controller.abort();
    expect(
      await runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
        ...options,
        signal: controller.signal,
      }),
    ).toMatchObject({ code: 1, cancelled: true });
  });
});
