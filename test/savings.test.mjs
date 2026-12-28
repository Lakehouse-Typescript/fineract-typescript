import test from "node:test";
import assert from "node:assert/strict";
import { fixture, customer, savings, openSavings, depositProduct, balanced, rejected } from "./helpers.mjs";

test("savings activation books the opening deposit and observes the minimum retained balance", (t) => {
  const db = fixture(t);
  customer(db);
  const id = savings(db, { minRequiredOpeningBalance: "25.50", minRequiredBalance: "10" });
  assert.equal(db.savings.get(id).summary.availableBalance, 15.5);
  db.savings.withdraw(id, { transactionAmount: 15.5 });
  rejected(
    () => db.savings.withdraw(id, { transactionAmount: "0.01" }),
    403,
    "error.msg.insufficient.account.balance",
  );
  rejected(() => db.savings.close(id), 403);
  db.savings.close(id, { withdrawBalance: true });
  assert.equal(db.savings.get(id).status.id, 600);
  assert.equal(db.savings.get(id).summary.accountBalance, 0);
  assert.equal(db.ledger.account(3).organizationRunningBalance, 0);
  rejected(() => db.savings.deposit(id, { transactionAmount: 1 }), 403);
  balanced(db);
});
test("money is exact for multiple decimal precisions and rejects unsafe values", (t) => {
  const db = fixture(t);
  customer(db);
  const id = savings(db);
  for (const value of [
    0,
    -1,
    "1.001",
    "1e9",
    "",
    null,
    false,
    Infinity,
    NaN,
    undefined,
    {},
    "12345678901234.56",
  ])
    rejected(() => db.savings.deposit(id, { transactionAmount: value }));
  for (let n = 0; n < 100; n++) db.savings.deposit(id, { transactionAmount: "0.01" });
  db.savings.withdraw(id, { transactionAmount: "0.90" });
  assert.equal(db.savings.get(id).summary.accountBalance, 0.1);
  const kwd = savings(db, { shortName: "KWD", name: "Dinar", digitsAfterDecimal: 3, currencyCode: "KWD" });
  db.savings.deposit(kwd, { transactionAmount: "0.001" });
  const yen = savings(db, { shortName: "JPY", name: "Yen", digitsAfterDecimal: 0, currencyCode: "JPY" });
  rejected(() => db.savings.deposit(yen, { transactionAmount: 1.1 }));
  db.savings.deposit(yen, { transactionAmount: 1 });
  assert.equal(db.ledger.account(1).balances.length, 3);
  assert.equal(db.ledger.account(1).organizationRunningBalance, undefined);
  assert.equal(balanced(db, "KWD").totalCredits, 0.001);
  assert.equal(balanced(db, "JPY").totalCredits, 1);
  balanced(db);
});
test("interest uses closing daily balances, posts once per period and compounds on the next day", (t) => {
  const db = fixture(t);
  customer(db);
  const id = savings(db, { nominalAnnualInterestRate: "3.65" });
  db.savings.deposit(id, { transactionDate: "2026-01-01", transactionAmount: 1000 });
  db.savings.withdraw(id, { transactionDate: "2026-01-06", transactionAmount: 500 });
  assert.equal(
    db.savings.command(id, "calculateInterest", { transactionDate: "2026-01-10" }).changes.interest,
    0.75,
  );
  assert.equal(db.savings.get(id).transactions.length, 2);
  db.savings.postInterest(id, "2026-01-10");
  db.savings.postInterest(id, "2026-01-10");
  assert.equal(db.savings.get(id).summary.accountBalance, 500.75);
  rejected(() => db.savings.deposit(id, { transactionDate: "2026-01-10", transactionAmount: 1 }));
  db.savings.postInterest(id, "2026-04-20");
  assert.equal(db.savings.get(id).summary.accountBalance, 505.76);
  assert.equal(db.ledger.account(5).organizationRunningBalance, 5.76);
  balanced(db);
});
test("undoing a transaction creates a matching journal and restores balances", (t) => {
  const db = fixture(t);
  customer(db);
  savings(db);
  openSavings(db, 1, 1);
  const deposit = db.savings.deposit(1, { externalId: "in", transactionAmount: 80 }).resourceId;
  const withdrawal = db.savings.withdraw(1, { externalId: "out", transactionAmount: 30 }).resourceId;
  rejected(() => db.savings.transaction(2, withdrawal), 404);
  rejected(() => db.savings.reverse(1, deposit), 403);
  rejected(() => db.ledger.reverse("S" + withdrawal), 403);
  db.savings.reverse(1, withdrawal);
  assert.equal(db.savings.transaction(1, "out").reversed, true);
  assert.equal(db.savings.get(1).summary.accountBalance, 80);
  rejected(() => db.savings.reverse(1, withdrawal), 403);
  db.savings.reverse(1, deposit);
  assert.equal(db.savings.get(1).summary.accountBalance, 0);
  assert.equal(db.ledger.account(3).organizationRunningBalance, 0);
  assert.equal(db.ledger.list({ transactionId: "RS" + deposit }).length, 2);
  balanced(db);
});
test("savings rejects duplicate IDs, backdated postings, future dates and conflicting currency precision", (t) => {
  const db = fixture(t);
  customer(db);
  savings(db);
  const tx = { transactionAmount: 10, transactionDate: "2026-04-05", externalId: "from-123" };
  db.savings.deposit(1, tx);
  rejected(() => db.savings.deposit(1, tx), 409);
  for (const transactionDate of ["2026-03-01", "2027-01-01"])
    rejected(() => db.savings.deposit(1, { transactionAmount: 1, transactionDate }));
  rejected(() =>
    db.savings.createProduct({ ...depositProduct, name: "Other", shortName: "OTH", digitsAfterDecimal: 3 }),
  );
  assert.equal(db.savings.get(1).transactions.length, 1);
  assert.equal(db.ledger.list().length, 2);
});
test("product-specific cash mappings and accounting disabled are distinct", (t) => {
  const db = fixture(t);
  customer(db);
  const custom = db.ledger.createAccount({ glCode: "1001", name: "Teller", type: 1 }).resourceId;
  const id = savings(db, { savingsReferenceAccountId: custom });
  db.savings.deposit(id, { transactionAmount: 12 });
  const off = savings(db, { name: "Off", shortName: "OFF", accountingRule: 1 });
  db.savings.deposit(off, { transactionAmount: 7 });
  assert.equal(db.ledger.account(custom).organizationRunningBalance, 12);
  assert.equal(db.ledger.list().length, 2);
  rejected(() => db.transfers.create({ fromAccountId: off, toAccountId: id, transferAmount: 1 }));
  assert.equal(db.savings.get(off).summary.accountBalance, 7);
  balanced(db);
});

test("a final withdrawal can settle the balance on the interest posting date", (t) => {
  const db = fixture(t);
  customer(db);
  const id = savings(db, { nominalAnnualInterestRate: 3.65 });
  db.savings.deposit(id, { transactionDate: "2026-01-01", transactionAmount: 1000 });
  db.savings.postInterest(id, "2026-01-10");
  db.savings.close(id, { closedOnDate: "2026-01-10", withdrawBalance: true });
  const a = db.savings.get(id);
  assert.equal(a.summary.totalInterestPosted, 1);
  assert.equal(a.summary.totalWithdrawals, 1001);
  assert.equal(a.summary.accountBalance, 0);
  assert.equal(db.ledger.account(3).organizationRunningBalance, 0);
  balanced(db);
});
