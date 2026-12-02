import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { runProcess, testSource, withDatabaseLease } from "../scripts/test-resource";

const source = testSource(process.env);
describe("owned database lifecycle (ordinary isolated test resources)", () => {
  it.each(["normal", "failure", "deadline"])(
    "%s closes clients/process before deleting only its owned database",
    async (mode) => {
      let name = "",
        dropped = false;
      const execute = withDatabaseLease(source, async (lease) => {
        name = lease.name;
        expect(new URL(lease.ownerUrl).pathname).not.toBe(new URL(source.ownerUrl).pathname);
        const pool = new Pool({ connectionString: lease.ownerUrl, max: 1 });
        try {
          await pool.query("create table lifecycle_probe(id integer primary key)");
          await pool.query("insert into lifecycle_probe values (1)");
          expect((await pool.query<{ id: number }>("select id from lifecycle_probe")).rows).toEqual(
            [{ id: 1 }],
          );
          if (mode === "failure") {
            const child = await runProcess(process.execPath, ["-e", "process.exit(7)"], {
              cwd: process.cwd(),
              env: process.env,
              quiet: true,
            });
            expect(child.code).toBe(7);
            expect(() => process.kill(child.pid!, 0)).toThrow();
            throw new Error("owned resource callback failure");
          }
          if (mode === "deadline") {
            const child = await runProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
              cwd: process.cwd(),
              env: process.env,
              timeoutMs: 30,
              quiet: true,
            });
            expect(child).toMatchObject({ timedOut: true, code: 1 });
            expect(() => process.kill(child.pid!, 0)).toThrow();
            throw new Error("owned child deadline");
          }
        } finally {
          await pool.end();
          dropped = true;
        }
      });
      if (mode === "normal") await execute;
      else
        await expect(execute).rejects.toThrow(
          mode === "failure" ? "owned resource callback failure" : "owned child deadline",
        );
      expect(dropped).toBe(true);
      const admin = new Pool({ connectionString: source.adminUrl, max: 1 });
      try {
        expect(
          (await admin.query("select datname from pg_database where datname=$1", [name])).rowCount,
        ).toBe(0);
      } finally {
        await admin.end();
      }
    },
  );
});
