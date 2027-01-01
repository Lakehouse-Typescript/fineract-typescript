# Fineract HTTP and embedded API examples

[Project overview](README.md) · [Quick start](README.md#quick-start) · [CLI](README.md#command-line) · [Features](FEATURES.md)

- [Create a client over HTTP](#create-a-client-over-http)
- [Embed the library](#embed-the-library)
- [Export repayment rows](#export-repayment-rows)
- [Serve an embedded database](#serve-an-embedded-database)
- [Verify the build](#verify-the-build)

## Create a client over HTTP

After the [local example](README.md#run-locally), start the server with `npm start`. Send these requests from a second terminal.

The server listens on `127.0.0.1:8080`. The default tenant is `default` and the default database is `fineract.sqlite` in the working directory. Use Ctrl+C to close the server.

```sh
api=http://127.0.0.1:8080/fineract-provider/api/v1
curl -sS "$api/clients" \
  -H 'Fineract-Platform-TenantId: default' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-enrollment' \
  -d '{"officeId":1,"firstname":"Taylor","lastname":"Example","active":true}'
curl -sS "$api/clients?fields=id,displayName,active"
```

The first request returns the client ID. Repeat it with the same key to receive the original result and the `X-Served-From-Cache: true` response header. Keys persist with the database. A different request using the same key returns HTTP 409.

## Embed the library

Build with `npm run build`. Run this example as an ES module inside the project, or install the local package in another project with `npm install /absolute/path/to/fineract-typescript`.

```ts
import { Fineract } from "fineract-typescript";

const bank = new Fineract({ businessDate: "2026-01-31" });
try {
  const { resourceId: clientId } = bank.clients.create({
    firstname: "Taylor", lastname: "Example", active: true,
  });
  const { resourceId: productId } = bank.savings.createProduct({
    name: "Everyday", shortName: "SAVE", currencyCode: "USD",
  });
  const { resourceId: id } = bank.savings.apply({ clientId, productId });
  bank.savings.approve(id);
  bank.savings.activate(id);
  bank.savings.deposit(id, { transactionAmount: "25.50" });

  console.log(bank.savings.get(id).summary.accountBalance); // 25.5
  console.log(bank.ledger.trialBalance("USD").balanced); // true
} finally {
  bank.close();
}
```

The library starts in memory. Pass `{ database: "demo.sqlite", tenant: "north" }` for durable, tenant-specific records. Use `bank.atomic(b => { ... })` to commit a group of synchronous commands together. Throwing inside the callback rolls back the group. Validation errors expose `status`, `code` and `parameter` through `FineractError`.

See [the complete example](examples/run.mjs) for loan origination, repayment from savings, and ledger reconciliation.

## Export repayment rows

Use `bank.loans.repaymentRows(loanId)` to read a snapshot of the installment schedule and posted payments. Each `RepaymentRow` contains an ISO date range, a currency code and its decimal precision. Monetary values are safe integers in minor units, ready for JSON or PostgreSQL `bigint` columns.

For the [example loan](examples/run.mjs), try this after disbursement and again after the savings transfers.

```ts
const rows = bank.loans.repaymentRows(loanId);
for (const row of rows) {
  console.log(row.dueDate, row.principalMinor, row.interestMinor, row.outstandingMinor);
}
```

The USD 300 loan has three installments of 10,000 cents principal and 300 cents interest. The January 31 anchor gives February 28, March 31 and April 30. Each row starts with `outstandingMinor` of 10,300 and reaches zero after payment.

- `period` starts at 1. The first `fromDate` uses the expected disbursement date until the loan is disbursed, then the actual date.
- `balanceMinor` is the scheduled principal left after that installment. `totalMinor` is its scheduled principal plus interest.
- `principalPaidMinor` and `interestPaidMinor` show how payments were allocated. Their sum plus `outstandingMinor` equals `totalMinor`.
- Pass an array of loan IDs for one consistent portfolio snapshot. `bank.loans.repaymentRows([7, 3, 7])` returns the periods of loan 7, then loan 3, then a fresh copy of loan 7. An empty array returns an empty result. The entire request succeeds together and a missing loan raises a 404.
- For large portfolios, pass one page of IDs at a time to bound memory. Each page reads its own snapshot. Scope stored rows by tenant, loan ID and period.

## Serve an embedded database

```ts
import { Fineract } from "fineract-typescript";
import { createFineractServer } from "fineract-typescript/server";

const bank = new Fineract({ database: "demo.sqlite" });
const server = createFineractServer(bank);
server.listen(8080, "127.0.0.1");
process.once("SIGINT", () => server.close(() => bank.close()));
```

Pass an array of instances to serve multiple tenants. Each tenant has its own resource IDs, retry keys, GL accounts and transactions. The tenant header selects an instance. Use a separate server per access boundary. Basic authentication applies to the entire server.

| CLI setting | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port, with `0` for an available port |
| `FINERACT_DB` | `fineract.sqlite` | SQLite path or `:memory:` |
| `FINERACT_TENANT` | `default` | Tenant identifier |
| `FINERACT_BUSINESS_DATE` | Current UTC date | Fixed ISO business date for repeatable tests |
| `FINERACT_USERNAME`, `FINERACT_PASSWORD` | Local open access | Set both to enable HTTP Basic authentication |

The local health endpoint is `GET /fineract-provider/actuator/health`. Keep the server on loopback and use synthetic data for development.

## Verify the build

- `npm test` builds the library and exercises the embedded engine and HTTP API.
- `npm run check` also verifies declarations, formatting, the packed library, the CLI, and recovery after a server restart.
- After building, run `node scripts/benchmark-repayment-rows.mjs` in the source checkout to compare direct exports with conversion from the full loan view for 3 and 360 installments.
- `npm pack` creates a local installable archive.
