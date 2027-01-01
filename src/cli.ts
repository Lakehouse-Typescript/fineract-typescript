#!/usr/bin/env node
import { createRequire } from "node:module";
import { Fineract } from "./index.js";
import { createFineractServer } from "./server.js";
import { int } from "./errors.js";
const usage = `Usage: fineract-typescript [options]

Start a local Fineract server on 127.0.0.1.

  -h, --help  Show this help
  --version   Print the installed version

Set PORT (default 8080) and FINERACT_DB (default fineract.sqlite) to choose the
listener port and database. Set FINERACT_TENANT and FINERACT_BUSINESS_DATE to
configure the tenant. Set FINERACT_USERNAME and FINERACT_PASSWORD together.

Example:
  PORT=8081 FINERACT_DB=demo.sqlite fineract-typescript`;

function main(args: string[]) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(usage);
    return;
  }
  if (args.length === 1 && args[0] === "--version") {
    const { version } = createRequire(import.meta.url)("../package.json") as { version: string };
    console.log(version);
    return;
  }
  if (args.length) {
    throw new Error(`Unexpected argument ${args[0]}. Run fineract-typescript --help for usage.`);
  }
  const env = process.env;
  const port = int(env.PORT ?? 8080, "PORT", 0, 65535);
  const password = env.FINERACT_PASSWORD;
  const username = env.FINERACT_USERNAME;
  if ((username || password) && !(username && password))
    throw new Error("Set both FINERACT_USERNAME and FINERACT_PASSWORD.");
  const bank = new Fineract({
    database: env.FINERACT_DB ?? "fineract.sqlite",
    tenant: env.FINERACT_TENANT,
    businessDate: env.FINERACT_BUSINESS_DATE,
  });
  const server = createFineractServer(bank, {
    credentials: username && password ? { username, password } : undefined,
    onError: (error) => console.error(error),
  });
  server.once("error", (error) => {
    console.error(error.message);
    bank.close();
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string")
      console.log(
        "Fineract TypeScript listening on http://127.0.0.1:" + address.port + "/fineract-provider/api/v1",
      );
  });
  const stop = () => server.close(() => bank.close());
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error("fineract-typescript: " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
