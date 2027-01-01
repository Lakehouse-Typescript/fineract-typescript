import { types } from "node:util";
import { requireThat } from "./errors.js";
import { Clients } from "./clients.js";
import { Ledger } from "./ledger.js";
import { Savings } from "./savings.js";
import { Loans } from "./loans.js";
import { Transfers } from "./transfers.js";
import { Store, type FineractOptions } from "./storage.js";

export { FineractError } from "./errors.js";
export type { FineractOptions, Result } from "./storage.js";
export type { Amount, Currency, CurrencyInput } from "./money.js";
export type { DateInput, Format } from "./dates.js";
export type { TransactionInput, ActionInput, ApplicationInput, ProductInput } from "./common.js";
export type { Clients, ClientInput } from "./clients.js";
export type { GLAccountInput, JournalFilter, JournalInput, JournalLine, Ledger } from "./ledger.js";
export type { LoanProductInput, LoanApplication, LoanPreview, Loans, RepaymentRow } from "./loans.js";
export type { LoanTerms } from "./schedule.js";
export type { SavingsProductInput, SavingsApplication, Savings } from "./savings.js";
export type { TransferInput, Transfers } from "./transfers.js";

export class Fineract {
  /** @internal */
  readonly store: Store;
  readonly clients: Clients;
  readonly ledger: Ledger;
  readonly savings: Savings;
  readonly loans: Loans;
  readonly transfers: Transfers;
  constructor(options: FineractOptions = {}) {
    this.store = new Store(options);
    this.clients = new Clients(this.store);
    this.ledger = new Ledger(this.store);
    this.savings = new Savings(this.store, this.clients, this.ledger);
    this.loans = new Loans(this.store, this.clients, this.ledger);
    this.transfers = new Transfers(this.store, this.savings, this.loans);
  }
  get tenant() {
    return this.store.tenant;
  }
  get businessDate() {
    return this.store.today();
  }
  clientAccounts(id: number) {
    this.clients.get(id);
    const savingsAccounts = this.savings.list(id).map((a) => ({
      id: a.id,
      accountNo: a.accountNo,
      externalId: a.externalId,
      productId: a.productId,
      productName: a.productName,
      currency: a.currency,
      status: a.status,
      accountBalance: a.summary.accountBalance,
      timeline: a.timeline,
    }));
    const loanAccounts = this.loans.list(id).map((a) => ({
      id: a.id,
      accountNo: a.accountNo,
      externalId: a.externalId,
      productId: a.loanProductId,
      productName: a.loanProductName,
      currency: a.currency,
      status: a.status,
      loanBalance: a.summary.totalOutstanding,
      originalLoan: a.principal,
      timeline: a.timeline,
    }));
    return { savingsAccounts, loanAccounts };
  }
  /** Atomically group synchronous commands. Throwing rolls back the entire group. */
  atomic<T>(operation: (bank: Fineract) => T extends PromiseLike<unknown> ? never : T): T {
    requireThat(!types.isAsyncFunction(operation), "Transactions must be synchronous.");
    return this.store.tx(() => operation(this));
  }
  close() {
    this.store.close();
  }
}

export type Client = ReturnType<Clients["get"]>;
export type LoanAccount = ReturnType<Loans["get"]>;
export type SavingsAccount = ReturnType<Savings["get"]>;
export type ClientAccounts = ReturnType<Fineract["clientAccounts"]>;
