import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pkg from "../package.json" with { type: "json" };

test("help, version and invalid options finish before server setup", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "fineract-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const entry = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  function run(flag) {
    return spawnSync(process.execPath, [entry, flag], {
      cwd,
      env: { PORT: "invalid", FINERACT_DB: "test.sqlite" },
      encoding: "utf8",
      timeout: 10000,
    });
  }
  const help = run("--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--version/);
  assert.equal(run("-h").stdout, help.stdout);
  assert.equal(run("--version").stdout, pkg.version + "\n");
  const error = run("--bad");
  assert.equal(error.status, 1);
  assert.equal(error.stdout, "");
  assert.match(error.stderr, /--bad.*--help/);
  assert.deepEqual(await readdir(cwd), []);
});
