import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createDatabaseLease, runProcess, testSource } from "./test-resource";

const ledgerFile = "test/ledger-authorization.integration.test.ts";
interface Assertion {
  status: string;
}
interface Suite {
  name: string;
  status: string;
  assertionResults: Assertion[];
}
interface Report {
  success: boolean;
  testResults: Suite[];
  [key: string]: unknown;
}

export function mergeReports(normal: Report, ledger: Report): Report {
  const suites = ledger.testResults.filter((suite) =>
    suite.name.endsWith("/ledger-authorization.integration.test.ts"),
  );
  if (
    normal.testResults.some((suite) =>
      suite.name.endsWith("/ledger-authorization.integration.test.ts"),
    ) ||
    suites.length !== 1 ||
    ledger.testResults.length !== 1 ||
    suites[0]!.assertionResults.length < 146 ||
    suites[0]!.assertionResults.some((test) => !["passed", "failed"].includes(test.status))
  ) {
    throw new Error(
      "Ledger routing/report incomplete: all original assertions must execute only in the isolated worker",
    );
  }
  const merged: Report = {
    ...normal,
    success: normal.success && ledger.success,
    testResults: [...normal.testResults, ...ledger.testResults],
  };
  for (const key of new Set([...Object.keys(normal), ...Object.keys(ledger)])) {
    if (
      key.startsWith("num") &&
      typeof normal[key] === "number" &&
      typeof ledger[key] === "number"
    ) {
      merged[key] = normal[key] + ledger[key];
    }
  }
  return merged;
}

export async function runApiTests(args: string[], env = process.env): Promise<void> {
  const source = testSource(env);
  const api = path.resolve(__dirname, "..");
  const root = path.resolve(api, "../..");
  const output = path.join(api, "test-results");
  await mkdir(output, { recursive: true });
  await rm(path.join(output, "vitest.json"), { force: true });
  const runDir = await mkdtemp(path.join(output, "run-"));
  // A unique output directory prevents a failed child being mistaken for an old green report.
  const lease = await createDatabaseLease(source);
  const receipt: Record<string, unknown> = {
    database: lease.receipt,
    processes: [],
    sharedDatabase: new URL(source.ownerUrl).pathname.slice(1),
  };
  const save = () =>
    writeFile(path.join(output, "ledger-resource.json"), JSON.stringify(receipt, null, 2));
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let failure: unknown,
    failed = false;
  const isolatedEnv = {
    ...env,
    DATABASE_URL: lease.ownerUrl,
    APP_DATABASE_URL: lease.appUrl,
    LEDGER_TEST_DB_NAME: lease.name,
    LEDGER_TEST_LEASE_ID: lease.id,
    LEDGER_TEST_SHARED_OWNER_URL: source.ownerUrl,
    LEDGER_TEST_SHARED_APP_URL: source.appUrl,
  };
  try {
    await save();
    const migration = await runProcess("pnpm", ["--filter", "@weave-order/db", "migrate"], {
      cwd: root,
      env: isolatedEnv,
      timeoutMs: 60_000,
      signal: abort.signal,
    });
    receipt.migration = migration;
    await save();
    if (migration.code !== 0)
      throw new Error(`Private test database migration failed: ${JSON.stringify(migration)}`);
    const paths = {
      normal: path.join(runDir, "normal.json"),
      ledger: path.join(runDir, "ledger.json"),
    };
    const common = ["exec", "vitest", "run"];
    const reportArgs = (file: string) => [
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${file}`,
    ];
    const results = await Promise.allSettled([
      runProcess(
        "pnpm",
        [...common, "--exclude", ledgerFile, ...args, ...reportArgs(paths.normal)],
        { cwd: api, env, signal: abort.signal },
      ),
      runProcess("pnpm", [...common, ledgerFile, ...args, ...reportArgs(paths.ledger)], {
        cwd: api,
        env: isolatedEnv,
        signal: abort.signal,
        timeoutMs: 180_000,
      }),
    ]);
    receipt.processes = results.map((result) =>
      result.status === "fulfilled" ? result.value : { error: String(result.reason) },
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected"
        ? [result.reason as unknown]
        : result.value.code === 0
          ? []
          : [new Error(`Test worker failed: ${JSON.stringify(result.value)}`)],
    );
    let merged: Report | undefined;
    try {
      merged = mergeReports(
        JSON.parse(await readFile(paths.normal, "utf8")) as Report,
        JSON.parse(await readFile(paths.ledger, "utf8")) as Report,
      );
      if (!merged.success) errors.push(new Error("A test report contains failures"));
    } catch (error) {
      errors.push(error);
    }
    if (merged) {
      merged.success = merged.success && errors.length === 0;
      await writeFile(path.join(output, "vitest.json"), JSON.stringify(merged));
    }
    if (errors.length)
      throw new AggregateError(errors, "API test workers failed; no failure is suppressed");
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    try {
      await lease.close();
    } catch (cleanup) {
      receipt.cleanupError = String(cleanup);
      failure = new AggregateError(
        failed ? [failure, cleanup] : [cleanup],
        "Owned ledger database cleanup failed",
      );
      failed = true;
    }
    try {
      await save();
      if (failed) {
        try {
          const report = JSON.parse(
            await readFile(path.join(output, "vitest.json"), "utf8"),
          ) as Report;
          report.success = false;
          await writeFile(path.join(output, "vitest.json"), JSON.stringify(report));
        } catch {
          /* Missing reports already fail the worker; never manufacture passing assertions. */
        }
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    }
  }
  if (failed) throw failure;
}

if (require.main === module) {
  runApiTests(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
