import assert from "node:assert/strict";
import { Fineract, FineractError } from "../dist/index.js";
export const businessDate = "2026-12-31";
export function fixture(t, options = {}) {
  const db = new Fineract({ businessDate, ...options });
  t.after(() => db.close());
  return db;
}
export const client = {
  firstname: "Sam",
  lastname: "Sample",
  officeId: 1,
  active: true,
  activationDate: "2026-01-01",
  externalId: "alpha",
};
export const depositProduct = {
  currencyCode: "USD",
  digitsAfterDecimal: 2,
  name: "Everyday Savings",
  shortName: "SAVE",
};
export const loanProduct = {
  name: "Installment loan",
  shortName: "LOAN",
  currencyCode: "USD",
  principal: 1000,
  numberOfRepayments: 3,
  repaymentEvery: 1,
  repaymentFrequencyType: 2,
  interestType: 0,
  amortizationType: 1,
  interestRatePerPeriod: 12,
  interestRateFrequencyType: 3,
};
export function customer(db) {
  return db.clients.create(client).resourceId;
}
export function savings(db, options = {}, clientId = 1) {
  const productId = db.savings.createProduct({ ...depositProduct, ...options }).resourceId;
  return openSavings(db, clientId, productId);
}
export function openSavings(db, clientId, productId) {
  const id = db.savings.apply({ clientId, productId, submittedOnDate: "2026-01-01" }).resourceId;
  db.savings.approve(id, { approvedOnDate: "2026-01-01" });
  db.savings.activate(id, { activatedOnDate: "2026-01-01" });
  return id;
}
export function loan(db, options = {}, clientId = 1) {
  const productId = db.loans.createProduct({ ...loanProduct, ...options }).resourceId;
  const id = db.loans.apply({
    clientId,
    productId,
    submittedOnDate: "2026-01-15",
    expectedDisbursementDate: "2026-01-31",
  }).resourceId;
  db.loans.approve(id, { approvedOnDate: "2026-01-20" });
  db.loans.disburse(id, { actualDisbursementDate: "2026-01-31" });
  return id;
}
export function rejected(fn, status = 400, code) {
  assert.throws(fn, (e) => e instanceof FineractError && e.status === status && (!code || e.code === code));
}
export function balanced(db, code = "USD") {
  const trial = db.ledger.trialBalance(code);
  assert.equal(trial.balanced, true);
  assert.equal(trial.totalDebits, trial.totalCredits);
  const totals = new Map();
  for (const row of db.ledger.list({ currencyCode: code })) {
    const sign = row.entryType.id === 2 ? 1 : -1;
    totals.set(
      row.transactionId,
      (totals.get(row.transactionId) ?? 0) + sign * Math.round(row.amount * 10 ** row.currency.decimalPlaces),
    );
  }
  for (const [id, n] of totals) assert.equal(n, 0, "Unbalanced journal " + id);
  return trial;
}
