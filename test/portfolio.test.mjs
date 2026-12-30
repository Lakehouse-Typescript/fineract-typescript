import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { customer, fixture, loan, loanProduct, rejected } from "./helpers.mjs";

test("portfolio exports follow request order and apply current repayments once per loan", (t) => {
  const db = fixture(t);
  customer(db);
  const usd = loan(db);
  const yen = loan(db, { name: "Yen", shortName: "JPY", currencyCode: "JPY", digitsAfterDecimal: 0 });
  const pending = db.loans.apply({
    clientId: 1,
    productId: 1,
    submittedOnDate: "2026-01-01",
    expectedDisbursementDate: "2026-01-31",
    repaymentsStartingFromDate: "2026-03-01",
  }).resourceId;
  const payment = db.loans.repay(usd, { transactionAmount: "100.53" });
  db.loans.adjust(usd, payment.resourceId, { transactionAmount: "101.08" });
  db.loans.repay(usd, { transactionAmount: "20.15" });
  db.loans.repay(yen, { transactionAmount: db.loans.get(yen).summary.totalOutstanding });
  const ids = Object.freeze([yen, pending, usd, yen, usd]);
  const expected = ids.flatMap((id) => db.loans.repaymentRows(id));
  const rows = db.loans.repaymentRows(ids);
  assert.deepEqual(rows, expected);
  assert.equal(rows[0].outstandingMinor, 0);
  assert.equal(rows[3].dueDate, "2026-03-01");
  assert.equal(rows[6].principalPaidMinor + rows[6].interestPaidMinor, 12123);
  rows[0].totalMinor = 0;
  assert.deepEqual(rows[9], expected[9]);
  assert.deepEqual(db.loans.repaymentRows(ids), expected);
  assert.deepEqual(db.loans.repaymentRows([usd]), db.loans.repaymentRows(usd));
  assert.deepEqual(db.loans.repaymentRows([]), []);
});

test("invalid portfolios abort the surrounding transaction and keep the first missing loan ID", (t) => {
  const db = fixture(t);
  customer(db);
  const id = loan(db);
  const before = db.loans.repaymentRows([id, id]);
  assert.throws(
    () =>
      db.atomic((bank) => {
        bank.loans.repay(id, { transactionAmount: "10.01" });
        assert.notDeepEqual(bank.loans.repaymentRows([id, id]), before);
        bank.loans.repaymentRows([id, 99, 27]);
      }),
    (e) => e.status === 404 && e.code === "error.msg.loan.not.found" && e.message.includes("99"),
  );
  assert.deepEqual(db.loans.repaymentRows([id, id]), before);
  for (const invalid of [0, -1, null, undefined, NaN, Number.MAX_SAFE_INTEGER + 1, 3.1]) {
    rejected(() => db.loans.repaymentRows([id, invalid]));
  }
  rejected(() => db.loans.repaymentRows(new Array(2)));
});

test("portfolio reads isolate tenants sharing the same SQLite database and loan IDs", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "portfolio-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const database = join(dir, "accounts.sqlite");
  const first = fixture(t, { database, tenant: "north" });
  const second = fixture(t, { database, tenant: "south" });
  for (const [bank, amount] of [
    [first, "120.01"],
    [second, "33.65"],
  ]) {
    customer(bank);
    const id = loan(bank, { principal: amount });
    bank.loans.repay(id, { transactionAmount: amount });
    bank.loans.apply({ clientId: 1, productId: 1, submittedOnDate: "2026-01-15" });
  }
  const ids = [2, 1];
  assert.notDeepEqual(first.loans.repaymentRows(ids), second.loans.repaymentRows(ids));
  for (const bank of [first, second]) {
    assert.deepEqual(
      bank.loans.repaymentRows(ids),
      ids.flatMap((id) => bank.loans.repaymentRows(id)),
    );
  }
});

test("a portfolio can request more loans than a traditional SQL parameter list", (t) => {
  const db = fixture(t);
  customer(db);
  const productId = db.loans.createProduct({ ...loanProduct, numberOfRepayments: 1 }).resourceId;
  const ids = db.atomic((bank) =>
    Array.from(
      { length: 1025 },
      () =>
        bank.loans.apply({
          clientId: 1,
          productId,
          submittedOnDate: "2026-01-01",
          expectedDisbursementDate: "2026-01-31",
        }).resourceId,
    ),
  );
  ids.reverse();
  const rows = db.loans.repaymentRows(ids);
  assert.deepEqual(
    rows.map((r) => r.loanId),
    ids,
  );
  assert.ok(rows.every((r) => r.period === 1 && r.balanceMinor === 0 && r.principalMinor === 100000));
});
