#!/usr/bin/env node
import { Fineract } from "./index.js";
import { createFineractServer } from "./server.js";
import { int } from "./errors.js";
const env = process.env;
if (process.argv.includes("--help")) {
  console.log(
    "Usage: fineract-typescript [--help]\nSet PORT, FINERACT_DB, FINERACT_TENANT, FINERACT_BUSINESS_DATE, FINERACT_USERNAME and FINERACT_PASSWORD to configure the local server.",
  );
  process.exit(0);
}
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
