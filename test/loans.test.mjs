import test from "node:test";
import assert from "node:assert/strict";
import { fixture, customer, loan, loanProduct, balanced, rejected } from "./helpers.mjs";

test("monthly declining-balance annuity keeps month-end anchors and clears the final cent", (t) => {
  const db = fixture(t);
  customer(db);
  loan(db);
  const a = db.loans.get(1);
  assert.deepEqual(
    a.repaymentSchedule.periods
      .slice(1)
      .map((p) => [p.dueDate, p.principalDue, p.interestDue, p.totalDueForPeriod]),
    [
      [[2026, 2, 28], 330.02, 10, 340.02],
      [[2026, 3, 31], 333.32, 6.7, 340.02],
      [[2026, 4, 30], 336.66, 3.37, 340.03],
    ],
  );
  assert.equal(a.summary.totalOutstanding, 1020.07);
  assert.equal(db.ledger.account(2).organizationRunningBalance, 1000);
  assert.equal(db.ledger.account(1).organizationRunningBalance, -1000);
  const id = db.loans.repay(1, { transactionDate: "2026-02-28", transactionAmount: "340.02" }).resourceId;
  assert.equal(db.loans.transaction(1, id).principalPortion, 330.02);
  assert.equal(db.ledger.account(4).organizationRunningBalance, 10);
  assert.equal(db.loans.get(1).summary.principalOutstanding, 669.98);
  db.loans.repay(1, { transactionAmount: 680.05 });
  assert.equal(db.loans.get(1).status.closedObligationsMet, true);
  assert.equal(db.ledger.account(2).organizationRunningBalance, 0);
  assert.equal(db.ledger.account(4).organizationRunningBalance, 20.07);
  assert.equal(db.ledger.account(1).organizationRunningBalance, 20.07);
  balanced(db);
});
test("flat interest, equal principal, partial payments and correction rollback", (t) => {
  const db = fixture(t);
  customer(db);
  loan(db, { principal: 300, amortizationType: 0, interestType: 1 });
  assert.equal(db.loans.get(1).summary.interestCharged, 9);
  const tx = db.loans.repay(1, { transactionAmount: 2 }).resourceId;
  assert.equal(db.loans.transaction(1, tx).interestPortion, 2);
  assert.equal(db.loans.transaction(1, tx).principalPortion, 0);
  rejected(() => db.loans.adjust(1, tx, { transactionAmount: 310 }), 403);
  assert.equal(db.loans.transaction(1, tx).reversed, false);
  assert.equal(db.loans.get(1).summary.totalRepayment, 2);
  const second = db.loans.adjust(1, tx, { transactionAmount: 105, externalId: "adjustment" }).resourceId;
  assert.equal(db.loans.transaction(1, "adjustment").principalPortion, 100);
  assert.equal(db.loans.transaction(1, second).interestPortion, 5);
  const last = db.loans.repay(1, { transactionAmount: 204 }).resourceId;
  rejected(() => db.loans.reverse(1, second), 403);
  db.loans.reverse(1, last);
  assert.equal(db.loans.get(1).status.id, 300);
  assert.equal(db.loans.get(1).summary.totalOutstanding, 204);
  db.loans.adjust(1, second, { transactionAmount: 0 });
  assert.equal(db.ledger.account(4).organizationRunningBalance, 0);
  balanced(db);
});
test("application lifecycle, principal bounds, disbursal undo and actual date recalculation", (t) => {
  const db = fixture(t);
  customer(db);
  const p = db.loans.createProduct({ ...loanProduct, minPrincipal: 100, maxPrincipal: 2000 }).resourceId;
  const input = {
    clientId: 1,
    productId: p,
    submittedOnDate: "2026-01-01",
    expectedDisbursementDate: "2026-02-01",
    externalId: "loan",
  };
  rejected(() => db.loans.apply({ ...input, principal: 99 }));
  const id = db.loans.apply(input).resourceId;
  rejected(() => db.loans.disburse(id), 403);
  rejected(() => db.loans.approve(id, { approvedLoanAmount: 1001 }));
  db.loans.approve(id, { approvedOnDate: "2026-01-20", approvedLoanAmount: 500 });
  rejected(() => db.loans.disburse(id, { actualDisbursementDate: "2026-01-19" }));
  db.loans.disburse(id, { actualDisbursementDate: "2026-02-02" });
  assert.equal(db.loans.byExternalId("loan").principal, 500);
  assert.deepEqual(db.loans.get(id).repaymentSchedule.periods[1].dueDate, [2026, 3, 2]);
  db.loans.command(id, "undoDisbursal");
  assert.equal(db.loans.get(id).status.id, 200);
  assert.equal(db.ledger.account(2).organizationRunningBalance, 0);
  db.loans.command(id, "undoapproval");
  assert.equal(db.loans.get(id).principal, 1000);
  db.loans.command(id, "withdrawnByClient");
  assert.equal(db.loans.get(id).status.id, 400);
  balanced(db);
});
test("preview is side effect free and accepts a custom first repayment date", (t) => {
  const db = fixture(t);
  db.loans.createProduct(loanProduct);
  const preview = db.loans.calculateSchedule({
    productId: 1,
    expectedDisbursementDate: "2024-01-31",
    repaymentsStartingFromDate: "2024-02-29",
  });
  assert.deepEqual(preview.periods[2].dueDate, [2024, 3, 29]);
  assert.equal(db.loans.list().length, 0);
  assert.equal(db.ledger.list().length, 0);
  for (const extra of [
    { repaymentEvery: 0 },
    { numberOfRepayments: 601 },
    { interestRatePerPeriod: -1 },
    { principal: "1.004" },
    { loanTermFrequency: 5 },
    { charges: [{ chargeId: 1 }] },
    { interestCalculationPeriodType: 0 },
  ]) {
    rejected(() => db.loans.calculateSchedule({ productId: 1, ...extra }));
  }
});
test("schedule invariants across 144 combinations of term, interest, amortization and frequency", (t) => {
  const db = fixture(t);
  db.loans.createProduct(loanProduct);
  let count = 0;
  for (const numberOfRepayments of [1, 7, 36])
    for (const interestType of [0, 1])
      for (const amortizationType of [0, 1])
        for (const repaymentFrequencyType of [0, 1, 2, 3])
          for (const interestRatePerPeriod of [0, "0.125", "13.45"]) {
            const p = db.loans.calculateSchedule({
              productId: 1,
              expectedDisbursementDate: "2024-01-31",
              principal: "1234.57",
              numberOfRepayments,
              interestType,
              amortizationType,
              repaymentFrequencyType,
              interestRatePerPeriod,
            });
            const rows = p.periods.slice(1);
            const total = (k) => rows.reduce((n, r) => n + Math.round(r[k] * 100), 0);
            assert.equal(total("principalDue"), 123457);
            assert.equal(total("totalDueForPeriod"), 123457 + total("interestDue"));
            assert.equal(rows.at(-1).principalLoanBalanceOutstanding, 0);
            assert.ok(rows.every((r) => r.principalDue > 0 && r.interestDue >= 0));
            assert.equal(rows.length, numberOfRepayments);
            count++;
          }
  assert.equal(count, 144);
});
test("zero-interest weekly loan, small principal and early overpayment protection", (t) => {
  const db = fixture(t);
  customer(db);
  loan(db, { principal: "0.05", numberOfRepayments: 4, repaymentFrequencyType: 1, interestRatePerPeriod: 0 });
  const a = db.loans.get(1);
  assert.deepEqual(a.repaymentSchedule.periods[1].dueDate, [2026, 2, 7]);
  assert.equal(a.summary.totalOutstanding, 0.05);
  rejected(() => db.loans.repay(1, { transactionAmount: 0.06 }), 403);
  db.loans.repay(1, { transactionAmount: 0.05 });
  assert.equal(db.loans.get(1).summary.totalOutstanding, 0);
  balanced(db);
});
