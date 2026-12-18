#!/usr/bin/env node
/**
 * HTTP 写入口错误映射扫描（WAN-352 口径，落库于 WAN-357）。
 *
 * 背景：PR #237 描述里的「17 个控制器 / 78 个写入口」不可复现——扫描脚本漏了
 * `apps/api/src/http/controllers.ts`（最大文件，26 个写入口）。结论本身没错，
 * 但下一个人照同一口径会再漏一次。这里把口径写成代码：每个写入口必须能归到
 * 一种错误映射，归不到的逐条列出，不再靠 PR 描述手写。
 *
 * 口径：
 * - 控制器文件：`apps/api/src/http/controllers.ts` + `*.controllers.ts` + `*.controller.ts`；
 * - 写入口：`@Post` / `@Patch` / `@Put` / `@Delete` 装饰器（一个方法挂两个装饰器算两条路由）；
 * - 映射判定：`rethrowHttp` / `withAgent` / `linkFailure` / `ToolStatusInterceptor`（`ok:false` 结果）/
 *   `QuoteAgentService`（内部 400 + 三态结果）/ `ImportBatchResult` 回执 / 自抛 400 / 显式 catch；
 * - 其余为未命中，必须逐条给理由（`KNOWN_UNMAPPED`）。
 *
 * 非硬门禁：默认只打印报告；发现未判定的写入口时退出码 1，便于 CI / PR 模板按需接入。
 *
 * 用法：node scripts/scan-http-error-mapping.mjs [--verbose]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const WRITE_DECORATORS = new Set(["Post", "Patch", "Put", "Delete"]);

/**
 * 已判定为「无需 rethrowHttp」的未命中入口。
 *
 * 每条都必须说明为什么错误映射不在这里发生；新增条目要经复核，不能当成历史允许名单。
 */
export const KNOWN_UNMAPPED = {
  "apps/api/src/http/controllers.ts#ensureDefaults":
    "只写系统默认值（revisions.ensureDefaults），无客户端可纠正错误；将来加校验时需显式映射",
  // s-020：控制器只做路由转发，错误映射在组合根 OpportunityMiningService.start
  // → rethrowHttp（带 error.code 信封的 MINING_NOT_CONFIGURED / MINING_ALREADY_ACTIVE）。
  // 不在这里重复 try/catch：那样会把组合根的映射复制成第二套、迟早漂移。
  "apps/api/src/http/opportunities.controllers.ts#startMining":
    "错误映射位于 OpportunityMiningService.start → rethrowHttp（组合根），见 opportunity-mining.service.ts",
};

const decoratorName = (decorator) => {
  const expression = decorator.expression;
  return ts.isCallExpression(expression) ? expression.expression.getText() : expression.getText();
};

/** 读控制器的类级标记：是否挂 ToolStatusInterceptor。 */
function classHasToolInterceptor(node) {
  return (ts.getDecorators(node) ?? [])
    .map(decoratorName)
    .some((name) => name === "UseInterceptors" && node.getText().includes("ToolStatusInterceptor"));
}

/**
 * 判定一个写入口的错误映射归属。
 *
 * 只做「方法体里有没有这一形状」的判定，不解析调用链：扫描的目标是防止新入口
 * 悄悄裸奔，不是做数据流分析。拿不准的落到 UNMAPPED，让人补理由。
 */
export function classifyWriteEndpoint(methodText, { toolInterceptor = false } = {}) {
  if (methodText.includes("rethrowHttp(")) return "rethrowHttp";
  if (methodText.includes("withAgent(")) return "withAgent";
  if (methodText.includes("linkFailure(")) return "linkFailure";
  if (toolInterceptor) return "tool-status-interceptor";
  // 报价 agent 的 `run(authorization, body)` 自己映射坏 body 400 + 执行失败三态结果。
  if (/this\.agent\.run\(\s*authorization\s*,\s*body\b/.test(methodText))
    return "quote-agent-internal";
  // 导入走整批 + 可判别回执（`ImportBatchResult.batchError`），不抛异常。
  if (methodText.includes("importing.execute(")) return "import-batch-receipt";
  if (methodText.includes("throw new BadRequestException")) return "self-400";
  if (methodText.includes("catch (")) return "explicit-catch";
  return "UNMAPPED";
}

export function scanHttpWriteEndpoints(rootDir) {
  const httpDir = path.join(rootDir, "apps/api/src/http");
  const files = fs
    .readdirSync(httpDir)
    .filter(
      (name) =>
        name === "controllers.ts" ||
        name.endsWith(".controllers.ts") ||
        name.endsWith(".controller.ts"),
    )
    .sort();

  const endpoints = [];
  for (const name of files) {
    const relative = path.posix.join("apps/api/src/http", name);
    const source = fs.readFileSync(path.join(httpDir, name), "utf8");
    const sourceFile = ts.createSourceFile(
      name,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    for (const statement of sourceFile.statements) {
      if (!ts.isClassDeclaration(statement)) continue;
      const toolInterceptor = classHasToolInterceptor(statement);
      for (const member of statement.members) {
        if (!ts.isMethodDeclaration(member)) continue;
        const decorators = (ts.getDecorators(member) ?? []).map(decoratorName);
        const writes = decorators.filter((decorator) => WRITE_DECORATORS.has(decorator));
        if (writes.length === 0) continue;

        const methodName = member.name.getText(sourceFile);
        const text = member.getText(sourceFile);
        const kind = classifyWriteEndpoint(text, { toolInterceptor });
        const line = sourceFile.getLineAndCharacterOfPosition(member.getStart(sourceFile)).line + 1;
        for (const decorator of writes) {
          endpoints.push({
            file: relative,
            line,
            method: `${decorator} ${methodName}`,
            kind,
          });
        }
      }
    }
  }

  const key = (endpoint) => `${endpoint.file}#${endpoint.method.split(" ")[1]}`;
  const misses = endpoints
    .filter((endpoint) => endpoint.kind === "UNMAPPED")
    .map((endpoint) => ({ ...endpoint, reason: KNOWN_UNMAPPED[key(endpoint)] ?? null }));

  return { controllers: files.length, endpoints, misses };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { controllers, endpoints, misses } = scanHttpWriteEndpoints(root);
  const verbose = process.argv.includes("--verbose");

  const counts = new Map();
  for (const endpoint of endpoints) {
    counts.set(endpoint.kind, (counts.get(endpoint.kind) ?? 0) + 1);
  }

  console.log("HTTP 写入口错误映射扫描（WAN-357）");
  console.log(`控制器文件: ${controllers}`);
  console.log(`写入口: ${endpoints.length}`);
  console.log(
    `映射分布: ${[...counts.entries()].map(([kind, count]) => `${kind}=${count}`).join(", ")}`,
  );

  const unexplained = misses.filter((miss) => miss.reason === null);
  const explained = misses.filter((miss) => miss.reason !== null);
  if (explained.length > 0) {
    console.log(`未命中但已判定（${explained.length}）:`);
    for (const miss of explained) {
      console.log(`  ${miss.file}:${miss.line} ${miss.method} — ${miss.reason}`);
    }
  }
  if (unexplained.length > 0) {
    console.log(`未命中且无理由（${unexplained.length}）:`);
    for (const miss of unexplained) {
      console.log(`  ${miss.file}:${miss.line} ${miss.method} — 无显式映射，会漏成 500`);
    }
  } else {
    console.log("未命中且无理由: 0");
  }

  if (verbose) {
    console.log("全部写入口:");
    for (const endpoint of endpoints) {
      console.log(`  ${endpoint.file}:${endpoint.line} ${endpoint.method} — ${endpoint.kind}`);
    }
  }

  process.exitCode = unexplained.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
