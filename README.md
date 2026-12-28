# Fineract TypeScript — Savings, loans and double-entry accounting

Simulate a lending workflow in Node.js with SQLite. Use the embedded library or a local HTTP server to test integrations against a [subset of the Fineract v1 API](FEATURES.md).

Node.js 22.15+ · [Quick start](#quick-start) · [Features](https://github.com/Lakehouse-Typescript/fineract-typescript/blob/main/FEATURES.md) · [Guide](https://github.com/Lakehouse-Typescript/fineract-typescript/blob/main/GUIDE.md) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs)

<a id="run-locally"></a>

## Quick start

Run the [repayment example](examples/run.mjs) from this checkout. It uses synthetic data.

```sh
npm ci
npm run example
```

The example deposits $500 into savings, disburses a $300 loan and pays three $103 installments from savings. It checks the $191 balance, $9 in interest and matching debit and credit totals.

## Integrate with your application

[Create a client over HTTP](GUIDE.md#create-a-client-over-http) · [Embed the library](GUIDE.md#embed-the-library) · [Configure tenants](GUIDE.md#serve-an-embedded-database) · [Verify the build](GUIDE.md#verify-the-build)
