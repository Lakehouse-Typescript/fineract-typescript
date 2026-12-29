import test from "node:test";
import assert from "node:assert/strict";
import { balanced, customer, fixture, loan, loanProduct, rejected, savings } from "./helpers.mjs";

test("repayment rows reconcile the January 31 loan with savings transfers and the ledger", (t) => {
  const db = fixture(t);
  customer(db);
  const id = loan(db, { principal: "300.00", interestType: 1 });
  const account = savings(db);
  db.savings.deposit(account, { transactionDate: "2026-01-02", transactionAmount: 500 });
  const rows = db.loans.repaymentRows(id);
  assert.deepEqual(rows[0], {
    loanId: id,
    period: 1,
    fromDate: "2026-01-31",
    dueDate: "2026-02-28",
    currencyCode: "USD",
    decimalPlaces: 2,
    principalMinor: 10000,
    interestMinor: 300,
    balanceMinor: 20000,
    totalMinor: 10300,
    principalPaidMinor: 0,
    interestPaidMinor: 0,
    outstandingMinor: 10300,
  });
  assert.deepEqual(
    rows.map((r) => [r.period, r.fromDate, r.dueDate, r.balanceMinor]),
    [
      [1, "2026-01-31", "2026-02-28", 20000],
      [2, "2026-02-28", "2026-03-31", 10000],
      [3, "2026-03-31", "2026-04-30", 0],
    ],
  );
  for (const row of rows) {
    db.transfers.create({
      fromAccountId: account,
      toAccountType: 1,
      toAccountId: id,
      transferDate: row.dueDate,
      transferAmount: row.totalMinor / 10 ** row.decimalPlaces,
    });
  }
  const closed = db.loans.repaymentRows(id);
  assert.deepEqual(
    closed,
    rows.map((r) => ({ ...r, outstandingMinor: 0, principalPaidMinor: 10000, interestPaidMinor: 300 })),
  );
  assert.equal(db.loans.get(id).status.closedObligationsMet, true);
  assert.equal(db.savings.get(account).summary.accountBalance, 191);
  assert.equal(db.ledger.account(4).organizationRunningBalance, 9);
  balanced(db);
});

test("partial repayments, reversals and corrections refresh a snapshot in interest-first order", (t) => {
  const db = fixture(t);
  customer(db);
  const id = loan(db);
  const rows = () => db.loans.repaymentRows(id);
  const original = rows();
  assert.deepEqual(
    original.map((r) => [r.principalMinor, r.interestMinor, r.totalMinor]),
    [
      [33002, 1000, 34002],
      [33332, 670, 34002],
      [33666, 337, 34003],
    ],
  );
  const first = db.loans.repay(id, { transactionAmount: "340.31" }).resourceId;
  assert.deepEqual(
    rows().map((r) => [r.principalPaidMinor, r.interestPaidMinor, r.outstandingMinor]),
    [
      [33002, 1000, 0],
      [0, 29, 33973],
      [0, 0, 34003],
    ],
  );
  const corrected = db.loans.adjust(id, first, { transactionAmount: "347.01" }).resourceId;
  assert.equal(rows()[1].principalPaidMinor, 29);
  const settle = db.loans.repay(id, { transactionAmount: "673.06" }).resourceId;
  assert.equal(db.loans.transaction(id, settle).principalPortion, 669.69);
  assert.equal(db.loans.transaction(id, settle).interestPortion, 3.37);
  db.loans.reverse(id, settle);
  db.loans.reverse(id, corrected);
  assert.deepEqual(rows(), original);
  assert.throws(
    () =>
      db.atomic(() => {
        db.loans.repay(id, { transactionAmount: "0.01" });
        assert.equal(rows()[0].interestPaidMinor, 1);
        throw Error("cancel");
      }),
    /cancel/,
  );
  assert.deepEqual(rows(), original);
  rejected(() => db.loans.repaymentRows(id + 1), 404);
  balanced(db);
});

test("minor units preserve ties to even, the last residual and the currency precision through JSON", (t) => {
  for (const [currencyCode, digitsAfterDecimal, principal, expected, interest] of [
    ["USD", 2, "0.29", [10, 10, 9], 0],
    ["USD", 2, "0.50", [17, 17, 16], 0],
    ["USD", 2, "1.50", [50, 50, 50], 2],
    ["JPY", 0, "250", [83, 83, 84], 2],
    ["KWD", 3, "0.350", [117, 117, 116], 4],
    ["USD", 6, "0.000450", [150, 150, 150], 4],
  ]) {
    const db = fixture(t);
    customer(db);
    const id = loan(db, { principal, currencyCode, digitsAfterDecimal, interestType: 1 });
    const rows = JSON.parse(JSON.stringify(db.loans.repaymentRows(id)));
    assert.deepEqual(
      rows.map((r) => r.principalMinor),
      expected,
    );
    for (const r of rows) {
      assert.equal(r.currencyCode, currencyCode);
      assert.equal(r.decimalPlaces, digitsAfterDecimal);
      assert.equal(r.interestMinor, interest);
      assert.equal(r.totalMinor, r.principalMinor + interest);
      assert.equal(r.outstandingMinor, r.totalMinor);
    }
    assert.equal(rows.at(-1).balanceMinor, 0);
  }
});

test("the approved amount, actual disbursement and custom due-date anchor drive row exports", (t) => {
  const db = fixture(t);
  const clientId = customer(db);
  const productId = db.loans.createProduct({ ...loanProduct, interestRatePerPeriod: 0 }).resourceId;
  const id = db.loans.apply({
    clientId,
    productId,
    submittedOnDate: "2026-01-01",
    expectedDisbursementDate: "2026-01-15",
    repaymentsStartingFromDate: "2026-02-28",
  }).resourceId;
  assert.equal(db.loans.repaymentRows(id)[0].fromDate, "2026-01-15");
  db.loans.approve(id, { approvedOnDate: "2026-01-10", approvedLoanAmount: "300.01" });
  db.loans.disburse(id, { actualDisbursementDate: "2026-01-31" });
  const rows = db.loans.repaymentRows(id);
  assert.deepEqual(
    rows.map((r) => [r.fromDate, r.dueDate, r.totalMinor]),
    [
      ["2026-01-31", "2026-02-28", 10000],
      ["2026-02-28", "2026-03-28", 10000],
      ["2026-03-28", "2026-04-28", 10001],
    ],
  );
});
