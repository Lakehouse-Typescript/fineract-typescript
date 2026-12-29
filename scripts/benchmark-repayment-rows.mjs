import assert from "node:assert/strict";
import { Fineract } from "../dist/index.js";
import { businessDate, customer, loan } from "../test/helpers.mjs";

const iso = ([y, m, d]) => [y, String(m).padStart(2, "0"), String(d).padStart(2, "0")].join("-");
function fromSchedule({ id, currency, repaymentSchedule }) {
  const scale = 10 ** currency.decimalPlaces;
  const minor = (n) => Math.round(n * scale);
  return repaymentSchedule.periods.slice(1).map((p) => ({
    loanId: id,
    period: p.period,
    fromDate: iso(p.fromDate),
    dueDate: iso(p.dueDate),
    currencyCode: currency.code,
    decimalPlaces: currency.decimalPlaces,
    principalMinor: minor(p.principalDue),
    interestMinor: minor(p.interestDue),
    balanceMinor: minor(p.principalLoanBalanceOutstanding),
    totalMinor: minor(p.totalDueForPeriod),
    principalPaidMinor: minor(p.principalPaid),
    interestPaidMinor: minor(p.interestPaid),
    outstandingMinor: minor(p.totalOutstandingForPeriod),
  }));
}

function measure(read, iterations) {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) read();
  return (1000 * (performance.now() - start)) / iterations;
}

for (const [count, iterations] of [
  [3, 450],
  [360, 42],
]) {
  const db = new Fineract({ businessDate });
  try {
    customer(db);
    const id = loan(db, {
      principal: count === 3 ? "300.29" : "30000.25",
      numberOfRepayments: count,
      interestType: count === 3 ? 1 : 0,
    });
    db.loans.repay(id, { transactionDate: "2026-02-28", transactionAmount: "105.12" });
    const read = [() => fromSchedule(db.loans.get(id)), () => db.loans.repaymentRows(id)];
    assert.deepEqual(read[0](), read[1]());
    const samples = [[], []];
    for (let run = 0; run < 24; run++) {
      for (const index of run % 2 ? [0, 1] : [1, 0]) {
        const time = measure(read[index], iterations);
        if (run >= 5) samples[index].push(time);
      }
    }
    const [view, direct] = samples.map((times) => times.sort((a, b) => a - b)[9]);
    console.log(
      `${count} installments, median µs per loan for get + convert ${view.toFixed(1)}, repaymentRows ${direct.toFixed(1)} (${(view / direct).toFixed(2)}x)`,
    );
  } finally {
    db.close();
  }
}
