// Run `npm run demo` from the repository root.

import { Fineract } from "fineract-typescript";
import assert from "node:assert/strict";

const bank = new Fineract({ businessDate: "2026-04-30" });
try {
  const { resourceId: clientId } = bank.clients.create({
    firstname: "Taylor",
    lastname: "Example",
    active: true,
    activationDate: "2026-01-01",
  });
  const savingsProduct = bank.savings.createProduct({
    name: "Everyday",
    shortName: "SAVE",
    currencyCode: "USD",
  });
  const { resourceId: accountId } = bank.savings.apply({
    productId: savingsProduct.resourceId,
    clientId,
    submittedOnDate: "2026-01-01",
  });
  bank.savings.approve(accountId, { approvedOnDate: "2026-01-01" });
  bank.savings.activate(accountId, { activatedOnDate: "2026-01-01" });
  bank.savings.deposit(accountId, { transactionDate: "2026-01-02", transactionAmount: "500.00" });

  const loanProduct = bank.loans.createProduct({
    name: "Three payments",
    shortName: "LOAN",
    currencyCode: "USD",
    principal: 300,
    numberOfRepayments: 3,
    interestType: 1,
    interestRateFrequencyType: 3,
    interestRatePerPeriod: 12,
  });
  const { resourceId: loanId } = bank.loans.apply({
    productId: loanProduct.resourceId,
    clientId,
    submittedOnDate: "2026-01-10",
    expectedDisbursementDate: "2026-01-31",
  });
  bank.loans.approve(loanId, { approvedOnDate: "2026-01-15" });
  bank.loans.disburse(loanId, { actualDisbursementDate: "2026-01-31" });
  const { repaymentSchedule } = bank.loans.get(loanId);
  for (const payment of repaymentSchedule.periods.slice(1)) {
    bank.transfers.create({
      fromAccountId: accountId,
      toAccountType: 1,
      toAccountId: loanId,
      transferDate: payment.dueDate,
      transferAmount: payment.totalDueForPeriod,
    });
  }
  const balance = bank.savings.get(accountId).summary.accountBalance;
  const loan = bank.loans.get(loanId);
  const trial = bank.ledger.trialBalance("USD");
  assert.equal(balance, 191);
  assert.equal(loan.summary.totalOutstanding, 0);
  assert.equal(loan.summary.interestPaid, 9);
  assert.equal(trial.balanced, true);
  console.log({
    savings: balance,
    loan: loan.status.value,
    interestPaid: loan.summary.interestPaid,
    debits: trial.totalDebits,
    credits: trial.totalCredits,
  });
} finally {
  bank.close();
}
