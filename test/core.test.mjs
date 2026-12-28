import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Fineract } from "../dist/index.js";
import {
  fixture,
  client,
  customer,
  savings,
  depositProduct,
  openSavings,
  loan,
  balanced,
  businessDate,
  rejected,
} from "./helpers.mjs";

test("client lifecycle, unique IDs and external lookups", (t) => {
  const db = fixture(t);
  const { resourceId: id } = db.clients.create({
    firstname: "A",
    lastname: "B",
    externalId: "abc",
    active: false,
    submittedOnDate: "14 January 2026",
  });
  assert.equal(db.clients.byExternalId("abc").status.id, 100);
  db.clients.update(id, { firstname: "Amy", mobileNo: "555-0100" });
  assert.equal(db.clients.get(id).displayName, "Amy B");
  rejected(() => db.clients.create({ ...client, externalId: "abc" }), 409);
  rejected(() => db.clients.activate(id, { activationDate: "2026-01-13" }));
  db.clients.activate(id, { activationDate: "15 Jan 2026" });
  assert.deepEqual(db.clients.get(id).activationDate, [2026, 1, 15]);
  rejected(() => db.clients.delete(id), 403);
  db.clients.close(id, { closedOnDate: "2026-01-30" });
  assert.equal(db.clients.get(id).status.id, 600);
  const pending = db.clients.create({ fullname: "Public library" }).resourceId;
  db.clients.delete(pending);
  rejected(() => db.clients.get(pending), 404);
  assert.ok(db.clients.create({ fullname: "New client" }).resourceId > pending);
});
test("names, offices and calendar dates have validation", (t) => {
  const db = fixture(t);
  for (const params of [
    {},
    { firstname: "Test" },
    { ...client, fullname: "B" },
    { ...client, officeId: 2 },
    { ...client, activationDate: "2026-02-29" },
    { ...client, dateOfBirth: "2026-02-01" },
    { ...client, activationDate: "2027-01-01" },
  ])
    rejected(() => db.clients.create(params));
  const id = db.clients.create({
    fullname: "Example",
    activationDate: "03/31/2026",
    dateFormat: "MM/dd/yyyy",
    active: true,
  }).resourceId;
  assert.deepEqual(db.clients.get(id).activationDate, [2026, 3, 31]);
});
test("pending clients cannot apply and clients with accounts cannot close", (t) => {
  const db = fixture(t);
  db.clients.create({ fullname: "Sam", submittedOnDate: "2026-01-01" });
  db.savings.createProduct(depositProduct);
  rejected(() => db.savings.apply({ clientId: 1, productId: 1 }), 403);
  db.clients.activate(1, { activationDate: "2026-01-01" });
  const id = db.savings.apply({ clientId: 1, productId: 1 }).resourceId;
  rejected(() => db.clients.close(1), 403);
  rejected(() => db.savings.activate(id), 403);
  db.savings.approve(id);
  db.savings.command(id, "undoapproval");
  db.savings.command(id, "reject");
  assert.equal(db.savings.get(id).status.id, 500);
  db.clients.close(1);
});
test("split manual entries, as-of totals and immutable reversing entries", (t) => {
  const db = fixture(t);
  const account = db.ledger.createAccount({ glCode: "3000", name: "Capital", type: 3 }).resourceId;
  const { transactionId } = db.ledger.post({
    officeId: 1,
    transactionDate: "2026-01-10",
    currencyCode: "USD",
    referenceNumber: "ref",
    debits: [
      { glAccountId: 1, amount: "3.01" },
      { glAccountId: 2, amount: 1 },
    ],
    credits: [{ glAccountId: account, amount: "4.01" }],
  });
  assert.equal(db.ledger.list({ transactionId }).length, 3);
  assert.equal(db.ledger.account(account).organizationRunningBalance, 4.01);
  db.ledger.reverse(transactionId, { transactionDate: "2026-02-01" });
  assert.equal(db.ledger.account(account).organizationRunningBalance, 0);
  assert.equal(db.ledger.trialBalance("USD", "2026-01-30").totalDebits, 4.01);
  assert.equal(db.ledger.list({ transactionId })[0].reversed, true);
  assert.equal(balanced(db).totalDebits, 8.02);
  rejected(() => db.ledger.reverse(transactionId), 403);
  rejected(() => db.ledger.reverse("R" + transactionId), 403);
});
test("malformed or unbalanced journals roll back all lines and currency registration", (t) => {
  const db = fixture(t);
  const req = {
    currencyCode: "USD",
    debits: [{ glAccountId: 1, amount: "0.10" }],
    credits: [{ glAccountId: 2, amount: "0.11" }],
  };
  rejected(() => db.ledger.post(req));
  rejected(() => db.ledger.post({ ...req, credits: [{ glAccountId: 999, amount: "0.10" }] }), 404);
  const locked = db.ledger.createAccount({
    glCode: "8000",
    type: 1,
    name: "Restricted",
    manualEntriesAllowed: false,
  }).resourceId;
  rejected(() => db.ledger.post({ ...req, credits: [{ glAccountId: locked, amount: "0.10" }] }), 403);
  assert.equal(db.ledger.list().length, 0);
  assert.equal(db.savings.createProduct({ ...depositProduct, digitsAfterDecimal: 3 }).resourceId, 1);
});
test("atomic embedded commands roll back all records and restore ID allocation", (t) => {
  const db = fixture(t);
  assert.throws(
    () =>
      db.atomic((bank) => {
        customer(bank);
        const id = savings(bank);
        bank.savings.deposit(id, { transactionAmount: 7 });
        throw new Error("cancel");
      }),
    /cancel/,
  );
  assert.equal(db.clients.list().length, 0);
  assert.equal(db.ledger.list().length, 0);
  assert.equal(db.savings.listProducts().length, 0);
  assert.equal(customer(db), 1);
  db.atomic((bank) => {
    rejected(() => bank.clients.create(client), 409);
    bank.clients.create({ ...client, externalId: "second" });
  });
  assert.equal(db.clients.list().length, 2);
});
test("file-backed tenant isolation and durable balances across multiple connections", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "fineract-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const database = join(directory, "books.sqlite");
  const first = new Fineract({ tenant: "one", database, businessDate });
  try {
    customer(first);
    savings(first);
    first.savings.deposit(1, { transactionAmount: "25.05" });
  } finally {
    first.close();
  }
  const a = fixture(t, { database, tenant: "one" }),
    b = fixture(t, { database, tenant: "two" }),
    other = fixture(t, { database, tenant: "one" });
  assert.equal(a.savings.get(1).summary.accountBalance, 25.05);
  assert.equal(b.clients.list().length, 0);
  assert.equal(customer(b), 1);
  other.savings.deposit(1, { transactionAmount: "0.05" });
  assert.equal(a.savings.get(1).summary.accountBalance, 25.1);
  assert.equal(balanced(b).totalCredits, 0);
  assert.equal(balanced(a).totalCredits, 25.1);
});
test("transfers clear on both legs and a failed repayment rolls back the withdrawal", (t) => {
  const db = fixture(t);
  customer(db);
  const from = savings(db),
    to = openSavings(db, 1, 1),
    credit = loan(db, { principal: 100, interestRatePerPeriod: 0 });
  db.savings.deposit(from, { transactionAmount: 250 });
  const req = { fromAccountId: from, toAccountId: to, transferAmount: 55 };
  db.transfers.create(req);
  assert.equal(db.savings.get(from).summary.accountBalance, 195);
  assert.equal(db.savings.get(to).summary.accountBalance, 55);
  rejected(() => db.savings.reverse(to, db.savings.get(to).transactions[0].id), 403);
  const count = db.ledger.list().length;
  rejected(
    () => db.transfers.create({ ...req, toAccountId: credit, toAccountType: 1, transferAmount: 101 }),
    403,
  );
  assert.equal(db.ledger.list().length, count);
  assert.equal(db.savings.get(from).summary.accountBalance, 195);
  db.transfers.create({ ...req, toAccountId: credit, toAccountType: 1, transferAmount: 100 });
  assert.equal(db.savings.get(from).summary.accountBalance, 95);
  assert.equal(db.loans.get(credit).status.id, 600);
  assert.equal(db.ledger.account(6).organizationRunningBalance, 0);
  assert.equal(db.transfers.list().length, 2);
  assert.equal(db.clientAccounts(1).savingsAccounts.length, 2);
  balanced(db);
});
test("transfers enforce owners, currencies, account identities and signed amounts", (t) => {
  const db = fixture(t);
  customer(db);
  savings(db);
  savings(db, { currencyCode: "EUR", shortName: "EUR", name: "Europe" });
  db.savings.deposit(1, { transactionAmount: 10 });
  for (const params of [
    { toAccountId: 1 },
    { toAccountId: 2 },
    { fromClientId: 2, toAccountId: 2 },
    { fromAccountType: 1, toAccountId: 2 },
  ])
    rejected(() => db.transfers.create({ fromAccountId: 1, transferAmount: 2, ...params }));
  assert.equal(db.transfers.list().length, 0);
  assert.equal(db.savings.get(1).summary.accountBalance, 10);
});

test("asynchronous transactions are rejected before their callbacks can run", async (t) => {
  const db = fixture(t);
  let entered = false;
  rejected(() =>
    db.atomic(async (bank) => {
      entered = true;
      await Promise.resolve();
      customer(bank);
    }),
  );
  await Promise.resolve();
  assert.equal(entered, false);
  assert.equal(db.clients.list().length, 0);
});
test("settlement on a closed client's loan remains final", (t) => {
  const db = fixture(t);
  customer(db);
  const id = loan(db, { principal: 100, interestRatePerPeriod: 0 });
  const repayment = db.loans.repay(id, { transactionAmount: 100 });
  db.clients.close(1);
  rejected(() => db.loans.reverse(id, repayment.resourceId), 403);
  assert.equal(db.loans.get(id).status.id, 600);
  balanced(db);
});
