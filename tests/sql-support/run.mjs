// PostgreSQL 17, isolated cluster; no Supabase credentials or env files required.
// Bootstrap provides Supabase auth/storage fixtures and pgTAP-compatible assertions.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const supportDirectory = import.meta.dirname;
const port = process.argv[2];
if (!port || !/^\d{4,5}$/.test(port)) throw new Error("Pass the port of a disposable local PostgreSQL 17 server.");
const bin = "C:/Program Files/PostgreSQL/17/bin/psql.exe";
const db = "maf_benefit_regression";
function run(database, label, sql) {
  const input = sql.trim().replace(/\r/g, "").replace(/\n[ \t]*\n+/g, "\n") + "\n\n";
  const result = spawnSync(bin, ["-X", "-w", "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1"], { input, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  if (result.status !== 0 || /(?:ERROR|FATAL|PANIC):/i.test(result.stderr) || result.error || /not ok - /.test(result.stdout)) {
    console.error(label, result.error ?? "", result.stdout.slice(-14000), result.stderr);
    process.exit(1);
  }
  console.log(label, "OK");
}
run("postgres", "drop previous disposable database", "drop database if exists " + db + ";");
run("postgres", "disposable database", "create database " + db + ";");
run(db, "Supabase fixture + assertions", readFileSync(join(supportDirectory, "bootstrap.sql"), "utf8"));
for (const file of readdirSync("supabase/migrations").filter(name => name.endsWith(".sql")).sort()) {
  const capMigration = file === "20261205090000_benefit_cap_period.sql";
  if (capMigration) run(db, "seed pre-migration benefits", readFileSync(join(supportDirectory, "pre-cap-period.sql"), "utf8"));
  run(db, file, readFileSync(join("supabase/migrations", file), "utf8"));
  if (capMigration) run(db, "verify pre-existing benefits/applications", readFileSync(join(supportDirectory, "post-cap-period.sql"), "utf8"));
}
for (const file of readdirSync("supabase/tests").filter(name => name.endsWith(".sql")).sort()) {
  run(db, file, readFileSync(join("supabase/tests", file), "utf8"));
}
run("postgres", "drop disposable database", "drop database " + db + ";");
