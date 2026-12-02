import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReceipt, requiredCases } from "./WAN-237-check-receipt.mjs";

// In-memory proposal model. The production implementation, database and HTTP stack are absent.
function abort(reason) {
  throw new Error(reason);
}

function order(lines = [["A", 100, "meter"]], status = "CONFIRMED") {
  return {
    status,
    lines: lines.map(([id, value, unit]) => ({ id, ordered: milli(value), unit })),
    shipments: [],
    audits: [],
  };
}

function milli(value) {
  const n = Math.round(value * 1000);
  if (!Number.isFinite(value) || value > 1e9 || !Number.isSafeInteger(n) || n <= 0) {
    abort("INVALID_QUANTITY");
  }
  return BigInt(n);
}

function progress(state) {
  const lines = state.lines.map(({ id, ordered, unit }) => {
    let draft = 0n;
    let shipped = 0n;
    for (const shipment of state.shipments) {
      for (const item of shipment.items.filter((item) => item.id === id)) {
        if (shipment.status === "DRAFT" || shipment.status === "PACKED") draft += item.amount;
        if (shipment.status === "SHIPPED" || shipment.status === "DELIVERED") shipped += item.amount;
      }
    }
    return { id, unit, ordered, draft, shipped, remaining: ordered - shipped, available: ordered - shipped - draft };
  });
  const full = lines.length > 0 && lines.every((line) => line.remaining === 0n);
  const sum = (key) => lines.reduce((total, line) => total + line[key], 0n);
  const pct = lines.every((line) => line.unit === lines[0].unit)
    ? sum("shipped") * 100n / sum("ordered")
    : lines.reduce((total, line) => total + (line.shipped * 10000n / line.ordered), 0n)
      / (BigInt(lines.length) * 100n);
  return { lines, full, pct: full ? 100 : Math.min(99, Number(pct)) };
}

function create(state, entries, key) {
  if (entries.length === 0) abort("INVALID_INPUT");
  const items = entries.map(([id, quantity, unit]) => {
    const line = state.lines.find((line) => line.id === id);
    if (!line) abort("RESOURCE_NOT_FOUND");
    if (unit !== line.unit) abort("UNIT_MISMATCH");
    return { id, amount: milli(quantity), unit };
  });
  const fingerprint = JSON.stringify(items.map(({ id, amount, unit }) => [id, String(amount), unit]));
  const existing = key && state.shipments.find((shipment) => shipment.key === key);
  if (existing) {
    if (existing.fingerprint !== fingerprint) abort("IDEMPOTENCY_CONFLICT");
    return existing;
  }
  if (!["CONFIRMED", "IN_PRODUCTION"].includes(state.status)) abort("INVALID_STATE_TRANSITION");
  for (const line of progress(state).lines) {
    const requested = items.filter((item) => item.id === line.id)
      .reduce((sum, item) => sum + item.amount, 0n);
    if (requested > line.available) abort("QUANTITY_EXCEEDED");
  }
  const shipment = {
    id: state.shipments.length + 1, key, fingerprint, items, status: "DRAFT",
    boxEvidence: { changes: [], discrepancy: false }, printJobs: [],
  };
  state.shipments.push(shipment);
  state.audits.push(`created:${shipment.id}`);
  return shipment;
}

function confirm(state, shipment) {
  if (shipment.status === "SHIPPED" || shipment.status === "DELIVERED") return shipment;
  if (!["DRAFT", "PACKED"].includes(shipment.status)) abort("INVALID_STATE_TRANSITION");
  if (!["CONFIRMED", "IN_PRODUCTION"].includes(state.status)) abort("INVALID_STATE_TRANSITION");
  if (progress(state).lines.some((line) => line.available < 0n)) abort("QUANTITY_EXCEEDED");
  if (shipment.boxEvidence.discrepancy) abort("DISCREPANCY");
  shipment.confirmedBoxEvidence = structuredClone(shipment.boxEvidence);
  shipment.status = "SHIPPED";
  shipment.shippedAt = 1; // Deterministic first-confirmation clock.
  if (progress(state).full) state.status = "SHIPPED";
  state.audits.push(`confirmed:${shipment.id}`);
  return shipment;
}

function cancel(state, shipment) {
  if (shipment.status === "CANCELLED") return shipment;
  if (!["DRAFT", "PACKED"].includes(shipment.status)) abort("INVALID_STATE_TRANSITION");
  if (shipment.printJobs?.some((job) => ["QUEUED", "SENT", "PRINTING"].includes(job.status)
      || (job.agent !== null && !job.trustedEnd))) abort("PRINT_JOB_ACTIVE");
  shipment.status = "CANCELLED";
  state.audits.push(`cancelled:${shipment.id}`);
  return shipment;
}

test("草稿 10 米占用，确认后实发 10 米；补 90 米确认后整单 100%", () => {
  const state = order();
  const first = create(state, [["A", 10, "meter"]]);
  assert.deepEqual(progress(state).lines[0], {
    id: "A", unit: "meter", ordered: 100000n, draft: 10000n, shipped: 0n,
    remaining: 100000n, available: 90000n,
  });
  confirm(state, first);
  assert.equal(state.status, "CONFIRMED");
  assert.equal(progress(state).pct, 10);
  assert.equal(progress(state).lines[0].remaining, 90000n);
  const second = create(state, [["A", 90, "meter"]]);
  assert.equal(progress(state).pct, 10);
  confirm(state, second);
  assert.equal(progress(state).pct, 100);
  assert.equal(progress(state).lines[0].remaining, 0n);
  assert.equal(state.status, "SHIPPED");
});

test("100 米的两个 60 米请求按两种提交顺序重放，每次仅接受首笔", () => {
  for (const keys of [["a", "b"], ["b", "a"]]) {
    const state = order();
    create(state, [["A", 60, "meter"]], keys[0]);
    assert.throws(() => create(state, [["A", 60, "meter"]], keys[1]), /QUANTITY_EXCEEDED/);
    assert.equal(state.shipments.length, 1);
    assert.equal(state.audits.length, 1);
    assert.equal(progress(state).lines[0].available, 40000n);
  }
});

test("同单位多行按数量加权，同一订单行的重复明细先累加", () => {
  const state = order([["A", 10, "meter"], ["B", 90, "meter"]], "IN_PRODUCTION");
  confirm(state, create(state, [["A", 3, "meter"], ["A", 7, "meter"]]));
  assert.equal(progress(state).pct, 10);
  assert.equal(state.status, "IN_PRODUCTION");
  assert.throws(() => create(state, [["B", 60, "meter"], ["B", 31, "meter"]]), /QUANTITY_EXCEEDED/);
  assert.equal(progress(state).lines[1].available, 90000n);
});

test("混合单位各行保留原单位，100% 要求逐行发完，已签收仍属于实发", () => {
  const state = order([["A", 100, "meter"], ["B", 2, "kilogram"]]);
  const first = confirm(state, create(state, [["A", 100, "meter"], ["B", 1, "kilogram"]]));
  first.status = "DELIVERED"; // Seed a historical delivered fact.
  assert.equal(progress(state).pct, 75);
  assert.deepEqual(progress(state).lines.map(({ remaining, unit }) => [remaining, unit]), [
    [0n, "meter"], [1000n, "kilogram"],
  ]);
  confirm(state, create(state, [["B", 1, "kilogram"]]));
  assert.equal(progress(state).pct, 100);
});

test("单批整单发完，重复确认返回同一单和首次时间，审计一次", () => {
  const state = order();
  const shipment = create(state, [["A", 100, "meter"]]);
  confirm(state, shipment);
  assert.equal(confirm(state, shipment), shipment);
  assert.equal(shipment.shippedAt, 1);
  assert.equal(state.status, "SHIPPED");
  assert.deepEqual(state.audits, ["created:1", "confirmed:1"]);
  assert.throws(() => cancel(state, shipment), /INVALID_STATE_TRANSITION/);
});

test("PACKED 草稿取消释放占用，重复取消无额外账变，旧单无法确认", () => {
  const state = order();
  const first = create(state, [["A", 60, "meter"]], "old");
  first.status = "PACKED";
  assert.throws(() => create(state, [["A", 100, "meter"]]), /QUANTITY_EXCEEDED/);
  assert.equal(cancel(state, first), first);
  assert.equal(cancel(state, first), first);
  assert.equal(create(state, [["A", 60, "meter"]], "old").status, "CANCELLED");
  assert.throws(() => confirm(state, first), /INVALID_STATE_TRANSITION/);
  confirm(state, create(state, [["A", 100, "meter"]], "new"));
  assert.deepEqual(state.audits, ["created:1", "cancelled:1", "created:2", "confirmed:2"]);
});

test("单位错、归属行错与舍入到零均整笔拒绝", () => {
  const state = order([["A", 10, "meter"], ["B", 10, "kilogram"]]);
  assert.throws(() => create(state, [["A", 5, "meter"], ["B", 1, "yard"]]), /UNIT_MISMATCH/);
  assert.throws(() => create(state, [["foreign", 1, "meter"]]), /RESOURCE_NOT_FOUND/);
  assert.throws(() => create(state, [["A", 0.0004, "meter"]]), /INVALID_QUANTITY/);
  assert.deepEqual(state.shipments, []);
  assert.deepEqual(state.audits, []);
});

test("0.333 + 0.667 按 milli 精确发完，接近满量仍不得显示 100%", () => {
  const state = order([["A", 1, "meter"]]);
  confirm(state, create(state, [["A", 0.333, "meter"], ["A", 0.6664, "meter"]]));
  assert.equal(progress(state).pct, 99);
  assert.equal(progress(state).lines[0].remaining, 1n);
  confirm(state, create(state, [["A", 0.001, "meter"]]));
  assert.equal(progress(state).pct, 100);
  assert.equal(milli(0.333) + milli(0.667), 1000n);
});

test("创建响应丢失后同键同内容回到同一发货单，同键异载荷冲突", () => {
  const state = order();
  const first = create(state, [["A", 10, "meter"]], "request-1");
  assert.equal(create(state, [["A", 10, "meter"]], "request-1"), first);
  assert.throws(() => create(state, [["A", 11, "meter"]], "request-1"), /IDEMPOTENCY_CONFLICT/);
  confirm(state, first);
  assert.equal(create(state, [["A", 10, "meter"]], "request-1").status, "SHIPPED");
  assert.deepEqual(state.audits, ["created:1", "confirmed:1"]);
});

test("历史两张 60 米草稿不得确认；取消一张后剩余一张可确认", () => {
  const state = order();
  const first = create(state, [["A", 60, "meter"]]);
  const legacy = { id: 2, items: first.items, status: "DRAFT" };
  state.shipments.push(legacy);
  assert.throws(() => confirm(state, first), /QUANTITY_EXCEEDED/);
  assert.equal(progress(state).lines[0].shipped, 0n);
  cancel(state, legacy);
  confirm(state, first);
  assert.equal(progress(state).pct, 60);
});

function queueJob(shipment, snapshot) {
  if (shipment.status === "CANCELLED") abort("SHIPMENT_CANCELLED");
  const job = {
    id: shipment.printJobs.length + 1, status: "QUEUED",
    agent: null, trustedEnd: false, snapshot, events: ["QUEUED"],
  };
  shipment.printJobs.push(job);
  return job;
}

function claim(shipment, job, agent) {
  if (shipment.status === "CANCELLED" || job.status !== "QUEUED" || job.agent !== null) return false;
  job.status = "SENT";
  job.agent = agent;
  job.events.push("SENT");
  return true;
}

function cancelJob(job) {
  if (job.status !== "QUEUED" || job.agent !== null) abort("PRINT_JOB_NOT_CANCELLABLE");
  job.status = "CANCELLED";
  job.events.push("CANCELLED");
}

function report(shipment, job, agent, next) {
  if (shipment.status === "CANCELLED" || !["SENT", "PRINTING"].includes(job.status)) {
    abort("PRINT_REPORT_STALE");
  }
  if (job.agent !== agent) abort("PRINT_AGENT_UNAUTHORIZED");
  if (job.status === next) return;
  job.status = next;
  job.trustedEnd = next === "DONE" || next === "FAILED";
  job.events.push(next);
}

const boxMutations = ["createBoxes", "pickScan", "verifyScan", "voidBox", "resolveDiscrepancy"];

function boxAction(shipment, action) {
  if (shipment.status === "CANCELLED") abort("SHIPMENT_CANCELLED");
  if (action === "reprintBox") {
    if (!["SHIPPED", "DELIVERED"].includes(shipment.status)) abort("SNAPSHOT_NOT_CONFIRMED");
    if (!shipment.confirmedBoxEvidence) abort("CONFIRMED_SNAPSHOT_MISSING");
    return queueJob(shipment, structuredClone(shipment.confirmedBoxEvidence));
  }
  if (!["DRAFT", "PACKED"].includes(shipment.status)) abort("SHIPMENT_EVIDENCE_FROZEN");
  shipment.boxEvidence.changes.push(action);
  if (action === "verifyScan") shipment.boxEvidence.discrepancy = true;
  if (action === "resolveDiscrepancy") shipment.boxEvidence.discrepancy = false;
}

test("任务取消先提交：尚未领取才能取消，领取返回空，迟到 PRINTING/DONE 均拒绝", () => {
  const state = order();
  const shipment = create(state, [["A", 60, "meter"]]);
  const job = queueJob(shipment);
  assert.throws(() => cancel(state, shipment), /PRINT_JOB_ACTIVE/);
  cancelJob(job);
  assert.equal(claim(shipment, job, "device"), false);
  for (const status of ["PRINTING", "DONE"]) {
    assert.throws(() => report(shipment, job, "device", status), /PRINT_REPORT_STALE/);
  }
  cancel(state, shipment);
  assert.throws(() => report(shipment, job, "device", "DONE"), /PRINT_REPORT_STALE/);
  assert.equal(progress(state).lines[0].available, 100000n);
  assert.deepEqual(job.events, ["QUEUED", "CANCELLED"]);
});

test("领取先提交：SENT/PRINTING 不能取消；只有原代理可信结束后才释放", () => {
  for (const terminal of ["DONE", "FAILED"]) {
    const state = order();
    const shipment = create(state, [["A", 60, "meter"]]);
    const job = queueJob(shipment);
    assert.throws(() => report(shipment, job, "other", "DONE"), /PRINT_REPORT_STALE/);
    assert.equal(claim(shipment, job, "device"), true);
    assert.throws(() => report(shipment, job, "other", "DONE"), /PRINT_AGENT_UNAUTHORIZED/);
    assert.throws(() => cancelJob(job), /PRINT_JOB_NOT_CANCELLABLE/);
    assert.throws(() => cancel(state, shipment), /PRINT_JOB_ACTIVE/);
    report(shipment, job, "device", "PRINTING");
    report(shipment, job, "device", "PRINTING");
    assert.throws(() => cancelJob(job), /PRINT_JOB_NOT_CANCELLABLE/);
    assert.throws(() => cancel(state, shipment), /PRINT_JOB_ACTIVE/);
    assert.equal(progress(state).lines[0].available, 40000n);
    report(shipment, job, "device", terminal);
    assert.throws(() => report(shipment, job, "device", terminal), /PRINT_REPORT_STALE/);
    assert.throws(() => report(shipment, job, "device", "PRINTING"), /PRINT_REPORT_STALE/);
    assert.deepEqual(job.events, ["QUEUED", "SENT", "PRINTING", terminal]);
    cancel(state, shipment);
    assert.equal(progress(state).lines[0].available, 100000n);
  }
});

test("历史被人工改成取消的已领取任务仍阻止释放", () => {
  const state = order();
  const shipment = create(state, [["A", 60, "meter"]]);
  const job = queueJob(shipment);
  claim(shipment, job, "device");
  job.status = "CANCELLED";
  assert.throws(() => cancel(state, shipment), /PRINT_JOB_ACTIVE/);
  assert.equal(progress(state).lines[0].available, 40000n);
});

test("箱事实先提交时确认按新事实判断；确认先提交时五个变更入口全部拒绝", () => {
  const state = order();
  const shipment = create(state, [["A", 10, "meter"]]);
  shipment.status = "PACKED";
  for (const action of boxMutations) {
    boxAction(shipment, action);
    if (action === "verifyScan") assert.throws(() => confirm(state, shipment), /DISCREPANCY/);
  }
  confirm(state, shipment);
  assert.deepEqual(shipment.confirmedBoxEvidence.changes, boxMutations);
  const before = structuredClone(shipment);
  for (const status of ["SHIPPED", "DELIVERED"]) {
    shipment.status = status;
    for (const action of boxMutations) {
      assert.throws(() => boxAction(shipment, action), /SHIPMENT_EVIDENCE_FROZEN/);
    }
    assert.deepEqual(shipment, { ...before, status });
  }
});

test("补打只用已确认快照，取消后六个箱入口均拒绝且无写入", () => {
  const state = order();
  const shipment = create(state, [["A", 10, "meter"]]);
  boxAction(shipment, "createBoxes");
  assert.throws(() => boxAction(shipment, "reprintBox"), /SNAPSHOT_NOT_CONFIRMED/);
  confirm(state, shipment);
  for (const status of ["SHIPPED", "DELIVERED"]) {
    shipment.status = status;
    const before = structuredClone(shipment.boxEvidence);
    const job = boxAction(shipment, "reprintBox");
    assert.deepEqual(job.snapshot, shipment.confirmedBoxEvidence);
    assert.deepEqual(shipment.boxEvidence, before);
  }
  const legacy = { ...shipment, confirmedBoxEvidence: undefined };
  assert.throws(() => boxAction(legacy, "reprintBox"), /CONFIRMED_SNAPSHOT_MISSING/);
  const cancelled = create(state, [["A", 10, "meter"]]);
  cancel(state, cancelled);
  const before = structuredClone(cancelled);
  for (const action of [...boxMutations, "reprintBox"]) {
    assert.throws(() => boxAction(cancelled, action), /SHIPMENT_CANCELLED/);
  }
  assert.deepEqual(cancelled, before);
});

function receiptFixture() {
  const testResults = Object.entries(requiredCases).map(([file, cases]) => ({
    name: `/checkout/apps/api/test/${file}`, status: "passed",
    assertionResults: cases.map((id) => ({ fullName: `suite [WAN-237:${id}] case`, status: "passed" })),
  }));
  const count = testResults.reduce((sum, suite) => sum + suite.assertionResults.length, 0);
  return {
    success: true, testResults, numTotalTests: count, numPassedTests: count,
    numFailedTests: 0, numPendingTests: 0, numTodoTests: 0,
  };
}

test("离线收据校验接受四文件且 12 个指定用例齐全的全通过报告", () => {
  const counts = checkReceipt(JSON.parse(JSON.stringify(receiptFixture())));
  assert.equal(counts.executed, 12);
  assert.equal(counts.failed, 0);
  assert.equal(counts.skipped, 0);
  assert.equal(Object.keys(counts.files).length, 4);
});

test("离线收据校验拒绝缺文件、空文件和缺失或重复指定用例", () => {
  const missingFile = receiptFixture();
  missingFile.testResults.pop();
  assert.throws(() => checkReceipt(missingFile), /指定四个/);
  const emptyFile = receiptFixture();
  emptyFile.testResults[0].assertionResults = [];
  assert.throws(() => checkReceipt(emptyFile), /执行数为 0/);
  const missingCase = receiptFixture();
  missingCase.testResults[0].assertionResults[0].fullName = "unrelated passing case";
  assert.throws(() => checkReceipt(missingCase), /缺失或重复用例/);
  const duplicateCase = receiptFixture();
  duplicateCase.testResults[0].assertionResults.push(duplicateCase.testResults[0].assertionResults[0]);
  assert.throws(() => checkReceipt(duplicateCase), /缺失或重复用例/);
});

test("离线收据校验拒绝失败、跳过、待办和不一致汇总，即使顶层标记成功", () => {
  for (const status of ["failed", "pending", "skipped", "todo", undefined]) {
    const receipt = receiptFixture();
    receipt.testResults[0].assertionResults[0].status = status;
    assert.throws(() => checkReceipt(receipt), /未识别状态/);
  }
  const missingDb = receiptFixture();
  missingDb.success = false;
  missingDb.testResults[0].status = "failed";
  assert.throws(() => checkReceipt(missingDb), /报告运行失败/);
  const incorrectTotals = receiptFixture();
  incorrectTotals.numFailedTests = 1;
  assert.throws(() => checkReceipt(incorrectTotals), /汇总计数/);
});
