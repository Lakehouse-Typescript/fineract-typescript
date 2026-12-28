import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const tmp = mkdtempSync(join(tmpdir(), "fineract-typescript-package-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const exec = (file, args, cwd = tmp) => execFileSync(file, args, { encoding: "utf8", cwd, timeout: 60_000 });
async function withServer(run) {
  const child = spawn(process.execPath, ["node_modules/fineract-typescript/dist/cli.js"], {
    cwd: tmp,
    env: {
      ...process.env,
      FINERACT_DB: join(tmp, "saved.sqlite"),
      FINERACT_TENANT: "test",
      PORT: "0",
      FINERACT_BUSINESS_DATE: "2026-02-01",
      FINERACT_USERNAME: "",
      FINERACT_PASSWORD: "",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout });
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
  try {
    const url = await Promise.race([
      once(lines, "line").then(
        ([line]) => line.match(/http:\/\/127\.0\.0\.1:\d+\/fineract-provider\/api\/v1/)[0],
      ),
      exited.then(() => {
        throw new Error("Server closed before startup.");
      }),
    ]);
    const response = await fetch(new URL("/fineract-provider/actuator/health", url));
    assert.equal((await response.json()).status, "UP");
    await run(url);
  } finally {
    lines.close();
    child.kill("SIGTERM");
    const [code] = await exited;
    clearTimeout(timer);
    assert.equal(code, 0);
  }
}
try {
  const [pkg] = JSON.parse(
    exec(npm, ["pack", "--ignore-scripts", "--json", "--pack-destination", tmp], process.cwd()),
  );
  for (const file of [
    "dist/index.js",
    "dist/index.d.ts",
    "dist/server.js",
    "dist/cli.js",
    "README.md",
    "FEATURES.md",
  ])
    assert.ok(
      pkg.files.some((f) => f.path === file),
      "Missing " + file,
    );
  assert.ok(pkg.files.every((f) => !f.path.match(/(^test\/|^src\/|\.sqlite|\.db$|^coverage\/)/)));
  writeFileSync(
    join(tmp, "package.json"),
    JSON.stringify({ name: "local-consumer", private: true, type: "module" }),
  );
  exec(npm, ["install", "--offline", "--no-fund", "--ignore-scripts", "--no-audit", join(tmp, pkg.filename)]);
  exec(process.execPath, [
    "--input-type=module",
    "-e",
    [
      'import { Fineract } from "fineract-typescript";',
      'import { createFineractServer } from "fineract-typescript/server";',
      "const bank=new Fineract();createFineractServer(bank);",
      'if(bank.clients.create({fullname:"Demo"}).resourceId!==1)throw new Error("Failed create");bank.close();',
    ].join(""),
  ]);
  if (process.platform !== "win32")
    assert.match(exec(join(tmp, "node_modules/.bin/fineract-typescript"), ["--help"]), /Usage/);
  exec(process.execPath, ["node_modules/fineract-typescript/examples/run.mjs"]);
  const enroll = {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "test-restart" },
    body: JSON.stringify({ fullname: "Demo" }),
  };
  await withServer(async (url) => {
    const res = await fetch(url + "/clients", enroll);
    assert.equal((await res.json()).resourceId, 1);
  });
  await withServer(async (url) => {
    const res = await fetch(url + "/clients", enroll);
    assert.equal(res.headers.get("X-Served-From-Cache"), "true");
    assert.equal((await res.json()).resourceId, 1);
    assert.equal((await (await fetch(url + "/clients")).json()).totalFilteredRecords, 1);
  });
  console.log("Packed library, example, CLI and restart verified in a clean consumer.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
