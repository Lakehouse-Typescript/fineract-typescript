# Fineract TypeScript - Manage loans, savings and double-entry accounting

Follow a loan from disbursement to repayment and check both sides of the ledger. The Node.js library uses SQLite for savings, loans and double-entry accounting. A local HTTP server exposes a [subset of the Fineract v1 API](FEATURES.md) for integration tests.

Node.js 22.15+ · [Quick start](#quick-start) · [Install from source](#install-from-source) · [CLI](#command-line) · [Features](https://github.com/Lakehouse-Typescript/fineract-typescript/blob/main/FEATURES.md) · [Guide](https://github.com/Lakehouse-Typescript/fineract-typescript/blob/main/GUIDE.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE)

<a id="run-locally"></a>

## Quick start

Run the [repayment example](examples/run.mjs) from the repository root with a fictional customer and account.

```sh
npm ci
npm run demo
```

The customer deposits $500 and repays a $300 loan from savings in three $103 installments. The output shows the remaining balance (`savings: 191`) and interest (`interestPaid: 9`). Debits and credits each total $1,418.

## Integrate with your application

## Command line

After `npm run build`, use `node dist/cli.js --help` for options or `node dist/cli.js --version` to check the version. The installed command is `fineract-typescript`.

Set `FINERACT_DB` to a local SQLite file to keep accounts between runs. Use `PORT` to give the HTTP service a separate address when running more than one example.

[Create a client over HTTP](GUIDE.md#create-a-client-over-http) · [Embed the library](GUIDE.md#embed-the-library) · [Configure tenants](GUIDE.md#serve-an-embedded-database) · [Verify the build](GUIDE.md#verify-the-build)

## Install from source

### Run the local CLI

After `npm install` and `npm run build` in the repository root, use these commands to see the options and version for `fineract-typescript`.

```sh
npm run --silent cli -- --help
npm run --silent cli -- --version
```

### Test the npm archive

Pack the checkout and install the archive in a temporary project. The final command prints the version of `fineract-typescript` from that project.

```sh
npm install
app=$(mktemp -d)
npm pack --silent --pack-destination "$app"
npm --prefix "$app" install "$app"/*.tgz
"$app/node_modules/.bin/fineract-typescript" --version
```
