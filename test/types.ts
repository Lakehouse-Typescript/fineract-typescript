import {
  Fineract,
  type LoanApplication,
  type RepaymentRow,
  type Amount,
  type TransactionInput,
} from "fineract-typescript";
import { createFineractServer } from "fineract-typescript/server";

function verify(bank: Fineract) {
  const id: number = bank.clients.create({ firstname: "Sydney", lastname: "Chen", active: true }).resourceId;
  const productId = bank.loans.createProduct({
    name: "Loan",
    shortName: "LOAN",
    currencyCode: "USD",
    principal: "200.00",
  }).resourceId;
  const loan: LoanApplication = { productId, clientId: id, principal: 150, numberOfRepayments: 3 };
  const loanId: number = bank.loans.apply(loan).resourceId;
  bank.loans.calculateSchedule({ productId });
  const rows: RepaymentRow[] = bank.loans.repaymentRows(loanId);
  const portfolio: RepaymentRow[] = bank.loans.repaymentRows([loanId] as const);
  const dueDate: string = rows[0]!.dueDate;
  const principalMinor: number = rows[0]!.principalMinor;
  const debt: number = bank.loans.get(loanId).summary.totalOutstanding;
  const payment: TransactionInput = { transactionAmount: debt };
  const amount: Amount = payment.transactionAmount;
  const total: number = bank.atomic((b) => b.ledger.trialBalance("USD").totalCredits);
  const server = createFineractServer(bank);
  // @ts-expect-error A transaction amount is required.
  bank.savings.withdraw(1, { transactionDate: "2026-04-01" });
  // @ts-expect-error The transaction must finish synchronously.
  bank.atomic(async () => 1);
  // @ts-expect-error A transfer originates from savings.
  bank.transfers.create({ fromAccountType: 1, fromAccountId: 1, toAccountId: 2, transferAmount: 5 });
  return { server, amount, total, dueDate, principalMinor, portfolio };
}
void verify;
