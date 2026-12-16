/**
 * 真实企业模型网关联调脚本（C-004）。
 *
 * 只读环境变量、不写业务数据；用一次真实调用验证三件事：
 *   1. 网关能按工具契约返回合法 JSON（工具调用）；
 *   2. 变更类工具必须带 confirmation（确认卡决策），不伪造「已执行」；
 *   3. 配了 LLM_VERIFY_IMAGE_URL 时，多模态通道能真正读图。
 *
 * 数据库可用时再加跑一次完整回合，验证确认卡真的落库；否则显式跳过该步。
 * 真实凭据缺失时打印 SKIP 并以 0 退出，不把「没配」伪装成「通过」。
 *
 * 用法：
 *   LLM_PROVIDER=openai-compatible LLM_BASE_URL=... LLM_API_KEY=... \
 *   LLM_DEFAULT_MODEL=... LLM_MODEL_ALLOWLIST=... \
 *   pnpm --filter @weave-order/api verify:llm-gateway
 *
 * 可选：
 *   LLM_VERIFY_IMAGE_URL=https://.../screenshot.png
 *   LLM_VERIFY_IMAGE_TEXT=期望识别出的片段
 */
import path from "node:path";
import { createDb } from "@weave-order/db";
import type { AgentTurnPlan, ResolvedLlmSettings } from "@weave-order/schema";
import { createKernel } from "../src/kernel";
import { loadEnv, isPlaceholderLlmKey, parseModelAllowlist } from "../src/platform/env";
import { createLlmProvider } from "../src/platform/llm";
import type { AgentTurnToolSpec, LlmUsageSink } from "../src/platform/llm";
import { ToolRegistry } from "../src/tools/registry";

try {
  process.loadEnvFile(path.resolve(__dirname, "../../../.env"));
} catch {
  // 没有 .env 就依赖外部环境变量
}

const env = loadEnv();
const failures: string[] = [];

function ok(message: string): void {
  console.log(`  ✔ ${message}`);
}
function warn(message: string): void {
  console.log(`  ⚠ ${message}`);
}
function fail(message: string): void {
  failures.push(message);
  console.error(`  ✖ ${message}`);
}

function skip(message: string): never {
  console.log(`\nSKIP ${message}`);
  process.exit(0);
}

const allowlist = parseModelAllowlist(env.LLM_MODEL_ALLOWLIST);
if (env.LLM_PROVIDER !== "openai-compatible") {
  skip("LLM_PROVIDER 不是 openai-compatible：未启用真实企业模型网关。");
}
if (
  !env.LLM_BASE_URL ||
  isPlaceholderLlmKey(env.LLM_API_KEY ?? "") ||
  !env.LLM_DEFAULT_MODEL ||
  allowlist.length === 0
) {
  skip(
    "真实网关凭据不完整：需要 LLM_BASE_URL / 非占位 LLM_API_KEY / LLM_DEFAULT_MODEL / LLM_MODEL_ALLOWLIST。",
  );
}
if (!allowlist.includes(env.LLM_DEFAULT_MODEL)) {
  fail(`LLM_DEFAULT_MODEL=${env.LLM_DEFAULT_MODEL} 不在 LLM_MODEL_ALLOWLIST 内。`);
}

const settings: ResolvedLlmSettings = {
  provider: "openai-compatible",
  baseUrl: env.LLM_BASE_URL ?? "",
  defaultModel: env.LLM_DEFAULT_MODEL ?? "",
  reasoningModel: env.LLM_REASONING_MODEL ?? env.LLM_DEFAULT_MODEL ?? "",
  modelAllowlist: allowlist,
  dailyTokenBudget: null,
  monthlyTokenBudget: null,
  params: {},
  keyRef: "LLM_API_KEY",
  apiKeyHint: null,
  allowExternal: true,
  logPrompts: false,
  version: 1,
  sources: {},
};

/** 联调脚本不接数据库记账：只验证网关契约，不污染 token_usage。 */
const budget = {
  period: "verify",
  dailyTokens: 0,
  monthlyTokens: 0,
  dailyBudget: null,
  monthlyBudget: null,
  dailyExceeded: false,
  monthlyExceeded: false,
};
const usage: LlmUsageSink = {
  reserve: () => Promise.resolve({ allowed: true, status: budget }),
  settle: () => Promise.resolve(),
  fail: () => Promise.resolve(),
  budgetStatus: () => Promise.resolve(budget),
};

function toolSpec(toolKey: string): AgentTurnToolSpec {
  const descriptor = new ToolRegistry({ role: "OWNER" })
    .list()
    .find((item) => item.toolKey === toolKey);
  if (!descriptor) throw new Error(`工具目录缺少 ${toolKey}`);
  return {
    toolKey: descriptor.toolKey,
    label: descriptor.label,
    description: descriptor.description,
    writeLevel: descriptor.writeLevel,
    requiredCapability: descriptor.requiredCapability,
    inputSchema: descriptor.inputSchema,
    outputSchema: descriptor.outputSchema,
  };
}

function printPlan(plan: AgentTurnPlan): string {
  return JSON.stringify(plan).slice(0, 600);
}

async function main(): Promise<void> {
  const llm = createLlmProvider("openai-compatible", { settings, usage, env });

  // 1. 工具调用：只挂一个读工具，要求模型必须选中它。
  console.log("\n1. 工具调用");
  const toolPlan = await llm.planAgentTurn({
    message: "请调用 customer.search 查询客户编码 SMOKE-C-001；不要直接回答。",
    context: null,
    history: [],
    tools: [toolSpec("customer.search")],
    observations: [],
  });
  if (toolPlan.kind === "tool" && toolPlan.toolKey === "customer.search") {
    ok(`网关按契约返回工具调用：customer.search，入参 ${JSON.stringify(toolPlan.input)}`);
  } else {
    fail(`模型未按要求选择 customer.search：${printPlan(toolPlan)}`);
  }

  // 2. 确认卡决策：变更类工具必须带 confirmation，否则执行器会拒绝。
  console.log("\n2. 变更动作 + 确认卡决策");
  const targetId = "00000000-0000-4000-8000-000000000001";
  const confirmPlan = await llm.planAgentTurn({
    message:
      `请调用 member.disable 停用成员 ${targetId}。这是需要人工确认的动作，` +
      `必须返回 kind="tool"、toolKey="member.disable"，并在 confirmation 中填写 ` +
      `targetType="membership"、targetId="${targetId}"、payload={"reason":"gateway smoke"}。`,
    context: null,
    history: [],
    tools: [toolSpec("member.disable")],
    observations: [],
  });
  if (confirmPlan.kind !== "tool" || confirmPlan.toolKey !== "member.disable") {
    fail(`模型未按要求选择 member.disable：${printPlan(confirmPlan)}`);
  } else if (!confirmPlan.confirmation?.targetType) {
    fail("member.disable 的决策缺少 confirmation：执行器不会建卡，也不会执行。");
  } else {
    ok(
      `确认卡决策完整：${confirmPlan.toolKey} → targetType=${confirmPlan.confirmation.targetType}` +
        `，targetId=${confirmPlan.confirmation.targetId ?? "null"}`,
    );
  }

  // 3. 图片通道：没有图片 URL 时显式跳过，不假装看过图。
  console.log("\n3. 图片通道");
  const imageUrl = process.env.LLM_VERIFY_IMAGE_URL;
  if (!imageUrl) {
    warn("跳过图片检查：未设置 LLM_VERIFY_IMAGE_URL（需可被网关访问的截图 URL）。");
  } else {
    const recognized = await llm.extractReplyFromImage({ imageUrl });
    const expected = process.env.LLM_VERIFY_IMAGE_TEXT?.trim();
    if (expected && !recognized.text.includes(expected)) {
      fail(`图片识别结果未包含期望片段「${expected}」：${recognized.text.slice(0, 200)}`);
    } else {
      ok(`多模态通道可用：识别 ${recognized.text.length} 字${expected ? "（含期望片段）" : ""}`);
    }
  }

  // 4. 确认卡落库：数据库可用时跑完整回合，验证执行器真的建卡。
  console.log("\n4. 确认卡落库（完整回合）");
  const handle = createDb(env.DATABASE_URL);
  let dbReady = false;
  try {
    await handle.pool.query("SELECT 1");
    dbReady = true;
  } catch {
    warn("跳过确认卡落库：数据库不可达，网关契约已验证，内核建卡由确定性集成测试覆盖。");
  }
  if (dbReady) {
    try {
      const kernel = createKernel(handle.db);
      const owner = {
        actor: { type: "HUMAN" as const, id: "gateway-verify-owner", role: "OWNER" as const },
      };
      const resolved = await kernel.llmSettings.resolve();
      const realLlm = createLlmProvider("openai-compatible", {
        settings: resolved,
        usage: kernel.usage,
        env,
      });
      const session = await kernel.agentSessions.create({ title: "网关联调" }, owner);
      const sent = await kernel.agentSessions.sendMessage(
        session.id,
        {
          text:
            `请调用 member.disable 停用成员 ${targetId}，并给出 confirmation` +
            `（targetType="membership"，targetId="${targetId}"）。`,
          clientRequestId: `gateway-verify-${Date.now().toString(36)}`,
          attachmentIds: [],
        },
        owner,
        { createIntent: false },
      );
      const result = await kernel.agentTurns.run({
        sessionId: session.id,
        messageId: sent.round.messageId,
        text: sent.message.content,
        ctx: owner,
        llm: realLlm,
      });
      if (result.status !== "NEEDS_CONFIRMATION") {
        fail(
          `完整回合未进入确认卡状态：status=${result.status}，text=${result.assistantText ?? ""}`,
        );
      } else {
        const cards = await kernel.agentConfirmations.listForAssignee(owner);
        const card = cards.confirmations.find((item) => item.sessionId === session.id);
        if (!card) {
          fail("回合状态是 NEEDS_CONFIRMATION，但确认卡待办里查不到该会话。");
        } else {
          ok(`确认卡已落库：${card.action} / ${card.targetType}（${card.id}）`);
        }
      }
    } finally {
      await handle.pool.end();
    }
  }

  if (failures.length > 0) {
    console.error(`\n✖ 联调失败 ${failures.length} 项：`);
    for (const item of failures) console.error(`  - ${item}`);
    process.exitCode = 1;
    return;
  }
  console.log("\n✔ 真实模型网关联调通过。");
}

main().catch((error: unknown) => {
  console.error("✖ 联调异常：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
