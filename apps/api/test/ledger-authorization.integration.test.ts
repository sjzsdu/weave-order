import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Pool } from "pg";
import { cleanupAuditInjection, leaseName } from "../scripts/test-resource";
import { withKernelScope } from "../src/kernel/tenant-scope";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { createDb } from "@weave-order/db";
import type { MemberRole } from "@weave-order/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { createKernel } from "../src/kernel";
import type { Kernel, KernelContext } from "../src/kernel";

// This suite never falls back to the business database and never silently skips.
const url = process.env.DATABASE_URL;
const appUrl = process.env.APP_DATABASE_URL;
if (
  !url ||
  !appUrl ||
  ["hostname", "port", "pathname"].some(
    (key) =>
      new URL(url)[key as "hostname" | "port" | "pathname"] !==
      new URL(appUrl)[key as "hostname" | "port" | "pathname"],
  )
) {
  throw new Error(
    "DATABASE_URL and APP_DATABASE_URL must explicitly select the same disposable database",
  );
}
if (
  !url ||
  (!/wan230_authz_test/.test(new URL(url).pathname) && process.env.AUTHZ_TEST_DISPOSABLE !== "1")
) {
  throw new Error("Use an explicitly created disposable wan230_authz_test database");
}
const expectedName = process.env.LEDGER_TEST_DB_NAME;
const leaseId = process.env.LEDGER_TEST_LEASE_ID;
const sharedUrl = process.env.LEDGER_TEST_SHARED_OWNER_URL;
const sharedAppUrl = process.env.LEDGER_TEST_SHARED_APP_URL;
if (
  !expectedName ||
  !leaseId ||
  !leaseName(expectedName) ||
  expectedName !== `wan230_ledger_${leaseId.replaceAll("-", "")}` ||
  new URL(url).pathname !== `/${expectedName}` ||
  !sharedUrl ||
  !sharedAppUrl ||
  new URL(sharedUrl).pathname === `/${expectedName}` ||
  ["hostname", "port"].some(
    (key) =>
      new URL(sharedUrl)[key as "hostname" | "port"] !== new URL(url)[key as "hostname" | "port"],
  ) ||
  ["hostname", "port", "pathname"].some(
    (key) =>
      new URL(sharedUrl)[key as "hostname" | "port" | "pathname"] !==
      new URL(sharedAppUrl)[key as "hostname" | "port" | "pathname"],
  )
) {
  throw new Error(
    "Ledger suite requires its supervisor-owned exclusive database and explicit shared writer targets",
  );
}
const shared = createDb(sharedUrl);
const sharedApp = new Pool({ connectionString: sharedAppUrl, max: 1 });
let sharedTenantId: string;
const handle = createDb(url);
const sql = handle.pool;
const tenantId = randomUUID();
const org = `ledger-${tenantId}`;
const roles: MemberRole[] = [
  "OWNER",
  "MANAGER",
  "SALES",
  "MERCHANDISER",
  "SAMPLE_ADMIN",
  "FINANCE",
  "VIEWER",
];
const members = new Map<MemberRole, string>();
let app: INestApplication;
let base: string;
let kernel: Kernel;
let sampleId: string;
let customerId: string;
const system: KernelContext = { actor: { type: "SYSTEM", id: "ledger-fixture" } };

function ctx(role: MemberRole): KernelContext {
  return {
    actor: { type: "HUMAN", id: `${role}-${tenantId}`, role },
    tenantId,
    membershipStatus: "ACTIVE",
    dataScope: "ALL",
    ownerId: members.get(role),
    ...{ credential: { source: "OIDC" as const } },
  };
}
function bearer(role: MemberRole) {
  return `Bearer dev:${role}-${tenantId}:${org}`;
}
async function http(path: string, authorization: string, body?: unknown) {
  const r = await fetch(`${base}/api/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: authorization, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  const identity = await sql.query<{ db: string; port: number }>(
    "select current_database() as db, inet_server_port() as port",
  );
  expect(identity.rows[0]?.db).toBe(new URL(url).pathname.slice(1));
  const marker = await sql.query<{ marker: string }>(
    "select shobj_description(oid,'pg_database') marker from pg_database where datname=current_database()",
  );
  expect(marker.rows[0]?.marker).toBe(`weave-test-lease:${leaseId}`);
  sharedTenantId = (
    await createKernel(shared.db).tenancy.createTenant(
      { slug: `ledger-writer-${leaseId}`, name: "Parallel shared audit writer" },
      system,
    )
  ).id;
  kernel = createKernel(handle.db, undefined, { tenantId });
  await sql.query("insert into tenants(id,slug,name) values ($1,$2,'Ledger test')", [
    tenantId,
    org,
  ]);
  for (const role of roles) {
    const id = randomUUID();
    members.set(role, id);
    await sql.query(
      "insert into memberships(id,tenant_id,subject,casdoor_org,role,data_scope,status) values ($1,$2,$3,$4,$5,'ALL','ACTIVE')",
      [id, tenantId, `${role}-${tenantId}`, org, role],
    );
  }
  const customer = await kernel.customers.create(
    { code: `C-${tenantId.slice(0, 8)}`, name: "Ledger customer" },
    { ...system, ownerId: members.get("OWNER") },
  );
  customerId = customer.id;
  sampleId = (
    await kernel.samples.create(
      {
        code: `S-${tenantId.slice(0, 8)}`,
        name: "Ledger sample",
        unit: "meter",
        costFloor: { amount: 1, currency: "CNY" },
      },
      system,
    )
  ).id;
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0);
  base = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => {
  const errors: unknown[] = [];
  for (const close of [
    () => app?.close(),
    () => sql.end(),
    () => sharedApp.end(),
    () => shared.pool.end(),
  ]) {
    try {
      await close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Ledger application/pools did not close");
});

async function auditResidue(pool: Pool) {
  return (
    await pool.query<{ triggers: number; functions: number }>(`select
    (select count(*)::int from pg_trigger where tgname='wan230_reject_audit') triggers,
    (select count(*)::int from pg_proc where proname='wan230_reject_audit') functions`)
  ).rows[0];
}

async function sharedWriteWhilePrivateFaultIsActive() {
  expect(await auditResidue(shared.pool)).toEqual({ triggers: 0, functions: 0 });
  const customer = await withKernelScope(sharedApp, sharedTenantId, async (scoped) => {
    const created = await scoped.customers.create(
      { code: `SW-${randomUUID()}`, name: "Concurrent unaffected write" },
      system,
    );
    expect((await scoped.customers.getById(created.id)).id).toBe(created.id);
    return created;
  });
  const count = await shared.pool.query<{ n: number }>(
    "select count(*)::int n from audit_log where entity_id=$1 and tenant_id=$2 and action='CUSTOMER_CREATED'",
    [customer.id, sharedTenantId],
  );
  expect(count.rows[0]?.n).toBe(1);
}

async function fixture() {
  const orderId = randomUUID(),
    itemId = randomUUID(),
    shipmentId = randomUUID(),
    receivableId = randomUUID();
  await sql.query(
    "insert into orders(id,tenant_id,customer_id,code,status,currency,total_amount) values ($1::uuid,$2,$3,$1::text,'CONFIRMED','CNY',10000)",
    [orderId, tenantId, customerId],
  );
  await sql.query(
    "insert into order_items(id,tenant_id,order_id,sample_id,position,description,quantity_milli,unit,unit_price_amount,line_total_amount) values ($1,$2,$3,$4,0,'Fabric',100000,'meter',100,10000)",
    [itemId, tenantId, orderId, sampleId],
  );
  await sql.query("insert into shipments(id,tenant_id,order_id,status) values ($1,$2,$3,'DRAFT')", [
    shipmentId,
    tenantId,
    orderId,
  ]);
  await sql.query(
    "insert into receivables(id,tenant_id,order_id,customer_id,amount,currency,due_date) values ($1,$2,$3,$4,10000,'CNY',now())",
    [receivableId, tenantId, orderId, customerId],
  );
  const quote = await kernel.quotes.generateDraft(
    {
      customerId,
      currency: "CNY",
      items: [
        {
          fabricSampleId: sampleId,
          quantity: { value: 1, unit: "meter" },
          unitPrice: { amount: 10000, currency: "CNY" },
        },
      ],
    },
    { actor: { type: "AGENT", id: "fixture" } },
  );
  return { orderId, itemId, shipmentId, receivableId, quoteId: quote.id };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const actions = [
  "receivable.create",
  "payment.record",
  "shipment.create",
  "shipment.confirm",
  "order.confirm",
  "quote.confirm",
] as const;
type Action = (typeof actions)[number];
function input(action: Action, f: Fixture): [string, unknown] {
  switch (action) {
    case "receivable.create":
      return [
        "receivables",
        {
          orderId: f.orderId,
          amount: { amount: 1000, currency: "CNY" },
          dueDate: "2027-01-01T00:00:00.000Z",
        },
      ];
    case "payment.record":
      return [
        `receivables/${f.receivableId}/payments`,
        { amount: { amount: 100, currency: "CNY" } },
      ];
    case "shipment.create":
      return [
        `orders/${f.orderId}/shipments`,
        {
          orderId: f.orderId,
          items: [{ orderItemId: f.itemId, quantity: { value: 1, unit: "meter" } }],
        },
      ];
    case "shipment.confirm":
      return [`shipments/${f.shipmentId}/ship`, {}];
    case "order.confirm":
      return [`orders/${f.orderId}/confirm`, {}];
    case "quote.confirm":
      return [`quotes/${f.quoteId}/confirm`, { baseVersion: 1 }];
  }
}
async function call(action: Action, f: Fixture, c: KernelContext) {
  const body = input(action, f)[1];
  switch (action) {
    case "receivable.create":
      return kernel.receivables.create(body, c);
    case "payment.record":
      return kernel.receivables.recordPayment(
        { ...(body as object), receivableId: f.receivableId },
        c,
      );
    case "shipment.create":
      return kernel.orderShipments.create(body, c);
    case "shipment.confirm":
      return kernel.orderShipments.markShipped(f.shipmentId, c);
    case "order.confirm":
      return kernel.orders.confirm(f.orderId, c);
    case "quote.confirm":
      return kernel.quotes.confirmDraft(f.quoteId, c, 1);
  }
}
async function snapshot() {
  const result = await sql.query<Record<string, unknown>>(
    `select
    (select count(*)::int from receivables where tenant_id=$1) as receivables,
    (select count(*)::int from receivable_payments where tenant_id=$1) as payments,
    (select coalesce(sum(paid_amount),0)::int from receivables where tenant_id=$1) as paid,
    (select count(*)::int from shipments where tenant_id=$1) as shipments,
    (select count(*)::int from shipment_items where tenant_id=$1) as shipment_items,
    (select count(*)::int from audit_log where tenant_id=$1) as audits,
    (select jsonb_agg(jsonb_build_array(id,status) order by id) from orders where tenant_id=$1) as orders,
    (select jsonb_agg(jsonb_build_array(id,status) order by id) from shipments where tenant_id=$1) as statuses,
    (select jsonb_agg(jsonb_build_array(id,status) order by id) from quotes where tenant_id=$1) as quotes`,
    [tenantId],
  );
  return result.rows[0]!;
}

describe.each(actions)("%s authorization at HTTP and kernel boundaries", (action) => {
  it.each(roles.flatMap((role) => ["http", "kernel"].map((boundary) => ({ role, boundary }))))(
    "$role at $boundary matches the approved role matrix",
    async ({ role, boundary }) => {
      const f = await fixture();
      if (action === "order.confirm")
        await sql.query("update orders set status='DRAFT' where id=$1", [f.orderId]);
      const allowed =
        role === "OWNER" ||
        role === "MANAGER" ||
        (action === "payment.record" && role === "FINANCE");
      const before = await snapshot();
      if (boundary === "http") {
        const [path, body] = input(action, f),
          r = await http(path, bearer(role), body);
        expect(r.status, JSON.stringify(r.body)).toBe(
          allowed ? (action === "quote.confirm" ? 200 : 201) : 403,
        );
      } else if (allowed) await call(action, f, ctx(role));
      else
        await expect(call(action, f, ctx(role))).rejects.toMatchObject({
          code: "PERMISSION_DENIED",
        });
      if (!allowed) expect(await snapshot()).toEqual(before);
      else {
        const audit = await sql.query(
          'select actor_type,actor_id,actor_role,tenant_id,"after" from audit_log where tenant_id=$1 order by seq desc limit 1',
          [tenantId],
        );
        expect(audit.rows[0]).toMatchObject({
          actor_type: "HUMAN",
          actor_id: `${role}-${tenantId}`,
          actor_role: role,
          tenant_id: tenantId,
          after: { authorization: { credential: { source: "OIDC" } } },
        });
      }
    },
  );
  it.each(["http", "kernel"])(
    "VIEWER ALL rejected with unchanged ledger/audit (%s)",
    async (boundary) => {
      const f = await fixture(),
        before = await snapshot();
      if (boundary === "kernel")
        await expect(call(action, f, ctx("VIEWER"))).rejects.toMatchObject({
          code: "PERMISSION_DENIED",
        });
      else {
        const [path, body] = input(action, f);
        const r = await http(path, bearer("VIEWER"), body);
        expect(r.status, JSON.stringify(r.body)).toBe(403);
      }
      expect(await snapshot()).toEqual(before);
    },
  );
  it.each(["OWNER", "MANAGER"] as const)(
    "%s read/write PAT rejected with unchanged ledger/audit",
    async (role) => {
      const token = await http("auth/tokens", bearer(role), {
        name: "Ledger PAT",
        scopes: ["read", "write"],
      });
      expect(token.status, JSON.stringify(token.body)).toBe(201);
      const f = await fixture(),
        before = await snapshot(),
        [path, body] = input(action, f);
      const r = await http(path, `Bearer ${String(token.body.token)}`, body);
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(await snapshot()).toEqual(before);
    },
  );
});

describe("scope, delegation and transaction guarantees", () => {
  it.each(actions)("%s rejects cross-tenant IDs at both boundaries", async (action) => {
    const f = await fixture(),
      other = randomUUID(),
      member = randomUUID();
    await sql.query(
      "insert into tenants(id,slug,name) values ($1::uuid,$1::text,'Foreign tenant')",
      [other],
    );
    await sql.query(
      "insert into memberships(id,tenant_id,subject,casdoor_org,role,data_scope,status) values ($1::uuid,$2,$1::text,$3,'OWNER','ALL','ACTIVE')",
      [member, other, `foreign-${other}`],
    );
    const foreign = createKernel(handle.db, undefined, { tenantId: other });
    const before = await snapshot(),
      c = { ...ctx("OWNER"), tenantId: other, ownerId: member };
    const foreignCalls = {
      "receivable.create": () => foreign.receivables.create(input(action, f)[1], c),
      "payment.record": () =>
        foreign.receivables.recordPayment(
          { amount: { amount: 100, currency: "CNY" }, receivableId: f.receivableId },
          c,
        ),
      "shipment.create": () => foreign.orderShipments.create(input(action, f)[1], c),
      "shipment.confirm": () => foreign.orderShipments.markShipped(f.shipmentId, c),
      "order.confirm": () => foreign.orders.confirm(f.orderId, c),
      "quote.confirm": () => foreign.quotes.confirmDraft(f.quoteId, c),
    };
    await expect(foreignCalls[action]()).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    const [path, body] = input(action, f);
    const foreignResponse = await http(path, `Bearer dev:${member}:foreign-${other}`, body);
    expect(foreignResponse.status, JSON.stringify(foreignResponse.body)).toBe(404);
    await sql.query("update memberships set status='DISABLED' where id=$1", [members.get("OWNER")]);
    try {
      expect([401, 403]).toContain((await http(path, bearer("OWNER"), body)).status);
    } finally {
      await sql.query("update memberships set status='ACTIVE' where id=$1", [members.get("OWNER")]);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("TEAM without a team falls back to OWN; NULL owner is visible only to ALL", async () => {
    const f = await fixture(),
      c = { ...ctx("MANAGER"), dataScope: "TEAM" as const, teamId: null };
    await expect(call("payment.record", f, c)).rejects.toMatchObject({
      code: "RESOURCE_NOT_FOUND",
    });
    await sql.query("update customers set owner_id=$1 where id=$2", [
      members.get("MANAGER"),
      customerId,
    ]);
    await call("payment.record", f, c);
    await sql.query("update customers set owner_id=null where id=$1", [customerId]);
    try {
      await expect(call("payment.record", f, c)).rejects.toMatchObject({
        code: "RESOURCE_NOT_FOUND",
      });
      await call("payment.record", f, ctx("OWNER"));
    } finally {
      await sql.query("update customers set owner_id=$1 where id=$2", [
        members.get("OWNER"),
        customerId,
      ]);
    }
  });

  it("session confirmations are audited as SESSION and explicit PAT takes precedence over Cookie", async () => {
    const login = await fetch(`${base}/api/auth/me`, {
      headers: { Authorization: bearer("OWNER") },
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeTruthy();
    const f = await fixture();
    const confirmed = await fetch(`${base}/api/quotes/${f.quoteId}/confirm`, {
      method: "POST",
      headers: { Cookie: cookie!, "Content-Type": "application/json" },
      body: JSON.stringify({ baseVersion: 1 }),
    });
    expect(confirmed.status).toBe(200);
    const audits = await sql.query<{ after: unknown }>(
      "select \"after\" from audit_log where entity_id=$1 and action='QUOTE_CONFIRMED'",
      [f.quoteId],
    );
    expect(audits.rows[0]?.after).toMatchObject({
      authorization: { credential: { source: "SESSION" } },
    });
    const token = await http("auth/tokens", bearer("OWNER"), {
      name: "cookie precedence",
      scopes: ["write"],
    });
    const f2 = await fixture(),
      before = await snapshot();
    const denied = await fetch(`${base}/api/quotes/${f2.quoteId}/confirm`, {
      method: "POST",
      headers: {
        Cookie: cookie!,
        Authorization: `Bearer ${String(token.body.token)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ baseVersion: 1 }),
    });
    expect(denied.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });

  it("quote replay checks current scope and delegated PAT checks role, scope and revocation", async () => {
    const f = await fixture();
    await kernel.quotes.confirmDraft(f.quoteId, ctx("OWNER"), 1, "replay-key");
    const before = await snapshot();
    await expect(
      kernel.quotes.confirmDraft(
        f.quoteId,
        { ...ctx("MANAGER"), dataScope: "OWN" },
        1,
        "replay-key",
      ),
    ).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    const token = await http("auth/tokens", bearer("MANAGER"), {
      name: "scope delegated",
      scopes: ["read", "write", "approve"],
    });
    const auth = `Bearer ${String(token.body.token)}`,
      f2 = await fixture();
    await sql.query("update memberships set data_scope='OWN' where id=$1", [
      members.get("MANAGER"),
    ]);
    try {
      expect(
        (
          await http("approvals/decide", auth, {
            id: f2.quoteId,
            kind: "quote",
            decision: "APPROVE",
          })
        ).body,
      ).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    } finally {
      await sql.query("update memberships set data_scope='ALL' where id=$1", [
        members.get("MANAGER"),
      ]);
    }
    await fetch(`${base}/api/auth/tokens/${String((token.body.tokenView as { id: string }).id)}`, {
      method: "DELETE",
      headers: { Authorization: bearer("MANAGER") },
    });
    expect(
      (await http("approvals/decide", auth, { id: f2.quoteId, kind: "quote", decision: "APPROVE" }))
        .status,
    ).toBe(401);
    expect((await snapshot()).payments).toEqual(before.payments);
  });

  it("warehouse preparation rejects VIEWER and out-of-scope members without state or audit changes", async () => {
    const f = await fixture();
    await sql.query(
      "insert into shipment_items(tenant_id,shipment_id,order_item_id,quantity_milli,unit) values ($1,$2,$3,1000,'meter')",
      [tenantId, f.shipmentId, f.itemId],
    );
    const before = await snapshot();
    const requests = [
      [`shipments/${f.shipmentId}/boxes`, { count: 1, autoAssign: true }],
      [`shipments/${f.shipmentId}/pick-scan`, {}],
      [`shipments/${f.shipmentId}/verify-scan`, {}],
    ] as const;
    for (const [path, body] of requests)
      expect((await http(path, bearer("VIEWER"), body)).status).toBe(403);
    await expect(
      kernel.print.jobs.createBoxes(
        { shipmentId: f.shipmentId, count: 1, autoAssign: true },
        { ...ctx("MANAGER"), dataScope: "OWN" },
      ),
    ).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    expect(await snapshot()).toEqual(before);
    const boxes = await kernel.print.jobs.createBoxes(
      { shipmentId: f.shipmentId, count: 1, autoAssign: true },
      ctx("OWNER"),
    );
    const box = boxes.boxes[0]!;
    await sql.query("update order_boxes set has_discrepancy=true where id=$1", [box.id]);
    for (const action of ["void", "resolve-discrepancy"])
      expect(
        (
          await http(`print/boxes/${box.id}/${action}`, bearer("VIEWER"), {
            note: "test",
            reason: "test",
          })
        ).status,
      ).toBe(403);
    await expect(
      kernel.orderShipments.markShipped(f.shipmentId, ctx("OWNER")),
    ).rejects.toMatchObject({ code: "KERNEL_REJECTED" });
    await kernel.print.jobs.resolveDiscrepancy(box.id, "核对完毕", ctx("OWNER"));
    await kernel.orderShipments.markShipped(f.shipmentId, ctx("OWNER"));
  });
  it.each(
    actions.flatMap((action) =>
      ["OWN", "TEAM"].flatMap((scope) =>
        [false, true].map((visible) => ({ action, scope, visible })),
      ),
    ),
  )("$action $scope visible=$visible at both boundaries", async ({ action, scope, visible }) => {
    const owner = members.get("OWNER")!,
      manager = members.get("MANAGER")!,
      team = randomUUID();
    await sql.query("update memberships set data_scope=$1,team_id=$2 where id=$3", [
      scope,
      scope === "TEAM" ? team : null,
      manager,
    ]);
    await sql.query("update memberships set team_id=$1 where id=$2", [
      scope === "TEAM" && visible ? team : null,
      owner,
    ]);
    await sql.query("update customers set owner_id=$1 where id=$2", [
      scope === "OWN" && visible ? manager : owner,
      customerId,
    ]);
    try {
      for (const boundary of ["kernel", "http"]) {
        const f = await fixture();
        if (action === "order.confirm")
          await sql.query("update orders set status='DRAFT' where id=$1", [f.orderId]);
        const before = await snapshot();
        if (boundary === "kernel") {
          const c = {
            ...ctx("MANAGER"),
            dataScope: scope as "OWN" | "TEAM",
            teamId: scope === "TEAM" ? team : null,
          };
          if (visible) await call(action, f, c);
          else
            await expect(call(action, f, c)).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND" });
        } else {
          const [path, body] = input(action, f),
            r = await http(path, bearer("MANAGER"), body);
          expect(r.status, JSON.stringify(r.body)).toBe(
            visible ? (action === "quote.confirm" ? 200 : 201) : 404,
          );
        }
        if (!visible) expect(await snapshot()).toEqual(before);
      }
    } finally {
      await sql.query("update memberships set data_scope='ALL',team_id=null where tenant_id=$1", [
        tenantId,
      ]);
      await sql.query("update customers set owner_id=$1 where id=$2", [owner, customerId]);
    }
  });

  it("approve PAT is delegated only on the legacy quote APPROVE route; draft/read remain available", async () => {
    const issued = await http("auth/tokens", bearer("OWNER"), {
      name: "delegated quote",
      scopes: ["read", "write", "approve"],
    });
    const auth = `Bearer ${String(issued.body.token)}`,
      f = await fixture();
    const direct = await http(`quotes/${f.quoteId}/confirm`, auth, { baseVersion: 1 });
    expect(direct.status).toBe(403);
    const legacy = await http("approvals/decide", auth, {
      id: f.quoteId,
      kind: "quote",
      decision: "APPROVE",
    });
    expect(legacy.body).toMatchObject({
      ok: true,
      data: { status: "SENT", actorType: "AGENT", credentialSource: "PAT" },
    });
    const audit = await sql.query(
      "select actor_type,actor_role,\"after\" from audit_log where entity_id=$1 and action='QUOTE_CONFIRMED'",
      [f.quoteId],
    );
    expect(audit.rows[0]).toMatchObject({
      actor_type: "AGENT",
      actor_role: "OWNER",
      after: {
        authorization: {
          delegated: true,
          credential: { source: "PAT", tokenId: (issued.body.tokenView as { id: string }).id },
        },
      },
    });
    const read = await http("orders", auth);
    expect(read.status).toBe(200);
    const draft = await http("orders", auth, {
      customerId,
      currency: "CNY",
      items: [
        {
          sampleId,
          quantity: { value: 1, unit: "meter" },
          unitPrice: { amount: 100, currency: "CNY" },
        },
      ],
    });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    for (const role of ["OWNER", "SALES"] as const) {
      const token = await http("auth/tokens", bearer(role), {
        name: "negative legacy",
        scopes: role === "OWNER" ? ["read", "write"] : ["read", "write", "approve"],
      });
      const f2 = await fixture(),
        before = await snapshot();
      const denied = await http("approvals/decide", `Bearer ${String(token.body.token)}`, {
        id: f2.quoteId,
        kind: "quote",
        decision: "APPROVE",
      });
      if (role === "OWNER") expect(denied.status).toBe(403);
      else expect(denied.body).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
      expect(await snapshot()).toEqual(before);
    }
  });

  it.each(["payment.record", "shipment.create"] as const)(
    "%s audit insertion failure rolls back business state",
    async (action) => {
      const f = await fixture(),
        before = await snapshot();
      await sql.query(
        `create function wan230_reject_audit() returns trigger language plpgsql as $$ begin if NEW.tenant_id = '${tenantId}'::uuid then raise exception 'wan230 injected audit failure'; end if; return NEW; end $$`,
      );
      await sql.query(
        "create trigger wan230_reject_audit before insert on audit_log for each row execute function wan230_reject_audit()",
      );
      try {
        await sharedWriteWhilePrivateFaultIsActive();
        await expect(call(action, f, ctx("OWNER"))).rejects.toThrow();
      } finally {
        await cleanupAuditInjection((statement) => sql.query(statement));
      }
      expect(await snapshot()).toEqual(before);
      expect(await auditResidue(sql)).toEqual({ triggers: 0, functions: 0 });
      await call(action, f, ctx("OWNER"));
      const restored = await snapshot();
      expect(restored.audits).toBe(Number(before.audits) + 1);
      expect(action === "payment.record" ? restored.paid : restored.shipments).toBe(
        Number(action === "payment.record" ? before.paid : before.shipments) +
          (action === "payment.record" ? 100 : 1),
      );
    },
  );

  it("shipment read paths filter OWN before returning details, lists or pending orders", async () => {
    const f = await fixture(),
      c = { ...ctx("MANAGER"), dataScope: "OWN" as const };
    await expect(kernel.orderShipments.getById(f.shipmentId, c)).rejects.toMatchObject({
      code: "RESOURCE_NOT_FOUND",
    });
    expect(await kernel.orderShipments.listByOrder(f.orderId, c)).toEqual([]);
    await sql.query("update memberships set data_scope='OWN' where id=$1", [
      members.get("MANAGER"),
    ]);
    try {
      expect((await http(`shipments/${f.shipmentId}`, bearer("MANAGER"))).status).toBe(404);
      expect((await http(`orders/${f.orderId}/shipments`, bearer("MANAGER"))).body).toEqual({
        shipments: [],
      });
      expect((await http("shipping/pending", bearer("MANAGER"))).body).toEqual({ orders: [] });
    } finally {
      await sql.query("update memberships set data_scope='ALL' where id=$1", [
        members.get("MANAGER"),
      ]);
    }
  });
});
