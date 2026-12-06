import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { classifyWriteEndpoint, scanHttpWriteEndpoints } from "./scan-http-error-mapping.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("写入口判定：有 rethrowHttp 的入口归为已映射（正例）", () => {
  const kind = classifyWriteEndpoint(`
    async update(body) {
      try {
        return await this.human.run(undefined, this.kernel, (kernel) => kernel.x(body));
      } catch (error) {
        rethrowHttp(error);
      }
    }
  `);
  assert.equal(kind, "rethrowHttp");
});

test("写入口判定：裸返回且无任何映射时归为 UNMAPPED（未命中例）", () => {
  const kind = classifyWriteEndpoint(`
    async bare(body) {
      return this.human.run(undefined, this.kernel, (kernel) => kernel.x(body));
    }
  `);
  assert.equal(kind, "UNMAPPED");
});

test("写入口判定：工具结果 / 报价 agent / 导入回执各有明确归属", () => {
  assert.equal(
    classifyWriteEndpoint(
      "return this.agent.run(authorization, this.kernel, (tools) => tools.x.execute());",
      {
        toolInterceptor: true,
      },
    ),
    "tool-status-interceptor",
  );
  assert.equal(
    classifyWriteEndpoint("return this.agent.run(authorization, body);"),
    "quote-agent-internal",
  );
  assert.equal(
    classifyWriteEndpoint(
      "return this.human.run(a, k, (kernel, ctx) => kernel.importing.execute(body, ctx));",
    ),
    "import-batch-receipt",
  );
});

test("真实仓库：覆盖 controllers.ts，且每个未命中都有判定理由", () => {
  const { controllers, endpoints, misses } = scanHttpWriteEndpoints(repoRoot);
  // 下界而不是等值：新增入口不应让测试变红，但覆盖缩水（漏扫文件）必须红。
  assert.ok(controllers >= 18, `控制器文件只有 ${controllers} 个：扫描口径漏了 controllers.ts？`);
  assert.ok(endpoints.length >= 104, `写入口只有 ${endpoints.length} 个：扫描口径漏了文件？`);
  assert.ok(
    endpoints.some((endpoint) => endpoint.file === "apps/api/src/http/controllers.ts"),
    "controllers.ts 没有被扫描到",
  );
  assert.deepEqual(
    misses
      .filter((miss) => miss.reason === null)
      .map((miss) => `${miss.file}:${miss.line} ${miss.method}`),
    [],
    "出现未判定的写入口：补错误映射，或在 KNOWN_UNMAPPED 写明理由",
  );
});
