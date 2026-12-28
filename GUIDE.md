# Fineract HTTP and embedded API examples

[Project overview and quick start](README.md)

- [Create a client over HTTP](#create-a-client-over-http)
- [Embed the library](#embed-the-library)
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
- `npm pack` creates a local installable archive.
