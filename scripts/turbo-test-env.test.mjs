import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const turbo = path.join(root, "node_modules", ".bin", "turbo");

/** Use real strict-mode task execution: a config-only assertion misses dropped variables. */
function runProbe(disposable) {
  const fixture = mkdtempSync(path.join(tmpdir(), "weave-turbo-env-"));
  try {
    mkdirSync(path.join(fixture, "packages", "probe"), { recursive: true });
    writeFileSync(path.join(fixture, "turbo.json"), readFileSync(path.join(root, "turbo.json")));
    writeFileSync(
      path.join(fixture, "package.json"),
      JSON.stringify({
        name: "turbo-env-fixture",
        private: true,
        packageManager: "pnpm@10.34.9",
      }),
    );
    writeFileSync(path.join(fixture, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
    writeFileSync(
      path.join(fixture, "packages", "probe", "package.json"),
      JSON.stringify({
        name: "@weave-test/env-probe",
        version: "0.0.0",
        scripts: { test: "node probe.cjs" },
      }),
    );
    writeFileSync(
      path.join(fixture, "packages", "probe", "probe.cjs"),
      `
      const assert = require("node:assert/strict");
      assert.equal(process.env.AUTHZ_TEST_DISPOSABLE, ${disposable === undefined ? "undefined" : JSON.stringify(disposable)});
      assert.equal(process.env.LEDGER_TEST_ADMIN_URL, ${disposable === undefined ? "undefined" : JSON.stringify("postgres://owner@127.0.0.1:59999/postgres")});
      const owner = new URL(process.env.DATABASE_URL);
      const app = new URL(process.env.APP_DATABASE_URL);
      for (const key of ["hostname", "port", "pathname"]) assert.equal(owner[key], app[key]);
      console.log("AUTHZ_TEST_ENV_PROBE_OK");
    `,
    );
    const env = {
      ...process.env,
      DATABASE_URL: "postgres://owner@127.0.0.1:59999/disposable_probe",
      APP_DATABASE_URL: "postgres://app@127.0.0.1:59999/disposable_probe",
      TURBO_TELEMETRY_DISABLED: "1",
    };
    delete env.AUTHZ_TEST_DISPOSABLE;
    delete env.LEDGER_TEST_ADMIN_URL;
    if (disposable !== undefined) {
      env.AUTHZ_TEST_DISPOSABLE = disposable;
      env.LEDGER_TEST_ADMIN_URL = "postgres://owner@127.0.0.1:59999/postgres";
    }
    // The probe only parses URLs and inspects env; it never connects to a database.
    const result = spawnSync(
      turbo,
      ["run", "test", "--filter=@weave-test/env-probe", "--env-mode=strict"],
      {
        cwd: fixture,
        env,
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /AUTHZ_TEST_ENV_PROBE_OK/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test("Turbo test task preserves explicit disposable opt-in and matching owner/app targets", () => {
  runProbe("1");
});

test("Turbo test task does not invent disposable opt-in when the operator omitted it", () => {
  runProbe(undefined);
});
