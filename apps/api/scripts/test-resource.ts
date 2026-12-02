import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { Pool } from "pg";

export interface TestSource {
  ownerUrl: string;
  appUrl: string;
  adminUrl: string;
}

export function testSource(env: NodeJS.ProcessEnv): TestSource {
  if (
    env.AUTHZ_TEST_DISPOSABLE !== "1" ||
    !env.DATABASE_URL ||
    !env.APP_DATABASE_URL ||
    !env.LEDGER_TEST_ADMIN_URL
  ) {
    throw new Error("Explicit disposable owner/app/admin test connections are required");
  }
  const owner = new URL(env.DATABASE_URL),
    app = new URL(env.APP_DATABASE_URL),
    admin = new URL(env.LEDGER_TEST_ADMIN_URL);
  if (
    !["localhost", "127.0.0.1"].includes(owner.hostname) ||
    !owner.port ||
    [app, admin].some((url) => url.hostname !== owner.hostname || url.port !== owner.port) ||
    app.pathname !== owner.pathname ||
    admin.pathname !== "/postgres" ||
    admin.username !== owner.username ||
    app.username !== "weave_app" ||
    ![owner, app, admin].every((url) => ["postgres:", "postgresql:"].includes(url.protocol))
  ) {
    throw new Error(
      "Test owner/app must match; admin must explicitly select the same local test cluster's postgres database",
    );
  }
  return { ownerUrl: owner.toString(), appUrl: app.toString(), adminUrl: admin.toString() };
}

const poolFor = (url: string) =>
  new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 1500, query_timeout: 5000 });
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const leaseName = (name: string) => /^wan230_ledger_[a-f0-9]{32}$/.test(name);

export interface DatabaseLease {
  name: string;
  id: string;
  ownerUrl: string;
  appUrl: string;
  receipt: {
    name: string;
    id: string;
    createdAt: string;
    owner: string;
    app: string;
    appSuperuser: boolean;
    appBypassRls: boolean;
    dropped: boolean;
  };
  close(): Promise<void>;
}

export async function createDatabaseLease(source: TestSource): Promise<DatabaseLease> {
  const sharedOwner = poolFor(source.ownerUrl),
    sharedApp = poolFor(source.appUrl);
  let identity:
    { owner: string; app: string; appSuperuser: boolean; appBypassRls: boolean } | undefined;
  const attestationErrors: unknown[] = [];
  try {
    const query =
      "select current_database() db, inet_server_addr()::text host, inet_server_port() port, current_user role, rolsuper, rolbypassrls from pg_roles where rolname=current_user";
    type Identity = {
      db: string;
      host: string;
      port: number;
      role: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    };
    const a = (await sharedOwner.query<Identity>(query)).rows[0];
    const b = (await sharedApp.query<Identity>(query)).rows[0];
    if (
      !a ||
      !b ||
      a.db !== b.db ||
      a.host !== b.host ||
      a.port !== b.port ||
      b.role !== "weave_app" ||
      b.rolsuper ||
      b.rolbypassrls
    ) {
      throw new Error("Owner/app test target or non-bypass application role attestation failed");
    }
    identity = {
      owner: a.role,
      app: b.role,
      appSuperuser: b.rolsuper,
      appBypassRls: b.rolbypassrls,
    };
  } catch (error) {
    attestationErrors.push(error);
  } finally {
    const closed = await Promise.allSettled([sharedOwner.end(), sharedApp.end()]);
    const errors = closed.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    attestationErrors.push(...errors);
  }
  if (attestationErrors.length || !identity) {
    throw new AggregateError(
      attestationErrors,
      "Test target/role attestation or pool closure failed",
    );
  }
  const attested = identity;

  const id = randomUUID(),
    name = `wan230_ledger_${id.replaceAll("-", "")}`;
  const marker = `weave-test-lease:${id}`;
  const admin = poolFor(source.adminUrl);
  const receipt = { name, id, createdAt: new Date().toISOString(), ...identity, dropped: false };
  let created = false,
    marked = false,
    closing: Promise<void> | undefined;
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      try {
        if (!created) return;
        const row = (
          await admin.query<{ owner: string; marker: string | null }>(
            "select pg_get_userbyid(datdba) owner, shobj_description(oid,'pg_database') marker from pg_database where datname=$1",
            [name],
          )
        ).rows[0];
        if (
          row &&
          (!leaseName(name) ||
            row.owner !== attested.owner ||
            (marked ? row.marker !== marker : row.marker !== null))
        ) {
          throw new Error(
            `Refusing to delete a database without this process's ownership: ${name}`,
          );
        }
        if (row) await admin.query(`DROP DATABASE ${quote(name)} WITH (FORCE)`);
        receipt.dropped = true;
      } finally {
        await admin.end();
      }
    })());
  try {
    await admin.query(`CREATE DATABASE ${quote(name)} OWNER ${quote(attested.owner)}`);
    created = true;
    await admin.query(`COMMENT ON DATABASE ${quote(name)} IS '${marker}'`);
    marked = true;
    const owner = new URL(source.ownerUrl),
      app = new URL(source.appUrl);
    owner.pathname = app.pathname = `/${name}`;
    return { name, id, ownerUrl: owner.toString(), appUrl: app.toString(), receipt, close };
  } catch (error) {
    try {
      await close();
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        `Failed provisioning/cleanup of owned test database ${name}`,
      );
    }
    throw error;
  }
}

export async function withDatabaseLease<T>(
  source: TestSource,
  use: (lease: DatabaseLease) => Promise<T>,
): Promise<T> {
  const lease = await createDatabaseLease(source);
  let result: T | undefined,
    failure: unknown,
    failed = false;
  try {
    result = await use(lease);
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    await lease.close();
  } catch (error) {
    throw new AggregateError(
      failed ? [failure, error] : [error],
      `Owned database cleanup failed: ${lease.name}`,
    );
  }
  if (failed) throw failure;
  return result as T;
}

export async function cleanupAuditInjection(
  query: (sql: string) => Promise<unknown>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const sql of [
    "DROP TRIGGER IF EXISTS wan230_reject_audit ON audit_log",
    "DROP FUNCTION IF EXISTS wan230_reject_audit() CASCADE",
  ]) {
    try {
      await query(sql);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Private audit fault cleanup failed");
}

export interface ProcessResult {
  pid: number | undefined;
  code: number;
  timedOut: boolean;
  cancelled: boolean;
}

/** A new process group owns only this invocation and its children, never the workspace daemon. */
export function runProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    quiet?: boolean;
  },
): Promise<ProcessResult> {
  if (process.platform === "win32")
    return Promise.reject(new Error("Test resource supervision requires POSIX process groups"));
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: options.quiet ? "ignore" : "inherit",
    });
    let timedOut = false,
      cancelled = false,
      stopping: Promise<void> | undefined;
    const signalGroup = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    };
    const stop = () => {
      // The launcher may exit before a descendant. Finish terminating its owned group
      // before resolving, so resource cleanup never races a surviving worker.
      stopping ??= (async () => {
        const errors: unknown[] = [];
        try {
          signalGroup("SIGTERM");
        } catch (error) {
          errors.push(error);
        }
        await new Promise((done) => setTimeout(done, 300));
        try {
          signalGroup("SIGKILL");
        } catch (error) {
          errors.push(error);
        }
        if (errors.length)
          throw new AggregateError(errors, "Owned process group termination failed");
      })();
      // Register a handler immediately; close below still propagates this failure.
      void stopping.catch(() => {});
    };
    const abort = () => {
      cancelled = true;
      stop();
    };
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            stop();
          }, options.timeoutMs);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const clear = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    };
    child.once("error", (error) => {
      clear();
      reject(error);
    });
    child.once("close", (code) => {
      clear();
      void Promise.resolve(stopping).then(
        () =>
          resolve({
            pid: child.pid,
            code: timedOut || cancelled ? 1 : (code ?? 1),
            timedOut,
            cancelled,
          }),
        (error: unknown) => reject(error instanceof Error ? error : new Error(String(error))),
      );
    });
  });
}
