import { type Clients } from "./clients.js";
import {
  type Account,
  type BaseProduct,
  type ApplicationInput,
  type ProductInput,
  type TransactionInput,
  type ActionInput,
  accountStatus,
  accountStart,
  timeline,
  checkName,
  enumValue,
  product,
  productView,
  transition,
} from "./common.js";
import { date, parts, type DateInput } from "./dates.js";
import { int, missing, optional, requireThat, state, supported } from "./errors.js";
import { type Ledger, type Posting } from "./ledger.js";
import { amount, checked, sum, units, type Amount } from "./money.js";
import { allocate, scheduleView, terms, termsView, type LoanTerms, type Terms } from "./schedule.js";
import { type Entity, type Store, Table, result } from "./storage.js";

export interface LoanProductInput extends ProductInput, LoanTerms {
  principal: Amount;
  minPrincipal?: Amount;
  maxPrincipal?: Amount;
  fundSourceAccountId?: number;
  loanPortfolioAccountId?: number;
  interestOnLoanAccountId?: number;
}
export interface LoanPreview extends LoanTerms {
  productId: number;
  expectedDisbursementDate?: DateInput;
  repaymentsStartingFromDate?: DateInput;
  submittedOnDate?: DateInput;
  dateFormat?: string;
  locale?: string;
  loanType?: string;
  charges?: unknown[];
}
export interface LoanApplication extends ApplicationInput, LoanTerms {
  expectedDisbursementDate?: DateInput;
  repaymentsStartingFromDate?: DateInput;
  loanType?: string;
}
/** One scheduled installment with ISO dates and integer amounts in the loan currency. */
export interface RepaymentRow {
  loanId: number;
  period: number;
  fromDate: string;
  dueDate: string;
  currencyCode: string;
  decimalPlaces: number;
  principalMinor: number;
  interestMinor: number;
  /** Scheduled principal remaining after this installment. */
  balanceMinor: number;
  totalMinor: number;
  principalPaidMinor: number;
  interestPaidMinor: number;
  /** Amount still owed on this installment after posted repayments. */
  outstandingMinor: number;
}
interface LoanProduct extends BaseProduct {
  terms: Terms;
  min: number;
  max?: number;
  cash: number;
  portfolio: number;
  income: number;
}
interface Loan extends Account {
  terms: Terms;
  proposed: number;
  expected: string;
  firstDue?: string;
}
interface LoanTx extends Entity {
  parentId: number;
  type: 1 | 2;
  date: string;
  value: number;
  principal: number;
  interest: number;
  balance: number;
  reversed?: boolean;
  transferId?: number;
  note?: string;
}
function paid(tx: LoanTx[]) {
  return sum(tx.filter((t) => !t.reversed && t.type === 2).map((t) => t.value));
}
function installmentRows(a: Loan, p: LoanProduct, allocation: ReturnType<typeof allocate>): RepaymentRow[] {
  return allocation.periods.map((r, i) => ({
    loanId: a.id,
    period: i + 1,
    fromDate: r.from,
    dueDate: r.due,
    currencyCode: p.currency.code,
    decimalPlaces: p.currency.decimalPlaces,
    principalMinor: r.principal,
    interestMinor: r.interest,
    balanceMinor: r.balance,
    totalMinor: r.principal + r.interest,
    principalPaidMinor: r.principalPaid,
    interestPaidMinor: r.interestPaid,
    outstandingMinor: r.principal + r.interest - r.principalPaid - r.interestPaid,
  }));
}

function checkPrincipal(value: number, min: number, max?: number) {
  requireThat(
    value >= min && (max === undefined || value <= max),
    "Principal is outside the product limits.",
    "principal",
  );
}
export class Loans {
  private readonly products: Table<LoanProduct>;
  private readonly accounts: Table<Loan>;
  private readonly payments: Table<LoanTx>;
  /** @internal */
  constructor(
    private readonly db: Store,
    private readonly clients: Clients,
    private readonly ledger: Ledger,
  ) {
    this.products = new Table(db, "loanproduct", (p) => p.shortName.toLowerCase());
    this.accounts = new Table(db, "loan", (a) => a.accountNo);
    this.payments = new Table(db, "loantransaction");
  }
  createProduct(input: LoanProductInput) {
    return this.db.tx(() => {
      const p = this.products.insert((id) => {
        const base = product(this.db, id, input),
          c = base.currency;
        checkName(this.products.all(), base.name);
        const defaults = terms(input, c);
        const min = input.minPrincipal == null ? 1 : units(input.minPrincipal, c, "minPrincipal");
        const max = input.maxPrincipal == null ? undefined : units(input.maxPrincipal, c, "maxPrincipal");
        checkPrincipal(defaults.principal, min, max);
        const cash = this.ledger.checkAccount(input.fundSourceAccountId ?? 1, 1);
        const portfolio = this.ledger.checkAccount(input.loanPortfolioAccountId ?? 2, 1);
        requireThat(cash !== portfolio, "Choose separate cash and portfolio accounts.");
        return {
          ...base,
          terms: defaults,
          min,
          max,
          cash,
          portfolio,
          income: this.ledger.checkAccount(input.interestOnLoanAccountId ?? 4, 4),
        };
      });
      return result(p.id);
    });
  }
  private productView(p: LoanProduct) {
    return {
      ...productView(p),
      ...termsView(p.terms, p.currency),
      minPrincipal: amount(p.min, p.currency),
      maxPrincipal: p.max === undefined ? undefined : amount(p.max, p.currency),
      fundSourceAccountId: p.cash,
      loanPortfolioAccountId: p.portfolio,
      interestOnLoanAccountId: p.income,
    };
  }
  getProduct(id: number) {
    return this.productView(this.products.get(id));
  }
  listProducts() {
    return this.products.all().map((p) => this.productView(p));
  }
  private prepare(input: LoanPreview) {
    supported(input.loanType !== undefined && input.loanType !== "individual", "loanType");
    supported(
      input.charges !== undefined && (!Array.isArray(input.charges) || input.charges.length),
      "charges",
    );
    const p = this.products.get(input.productId),
      t = terms(input, p.currency, p.terms);
    checkPrincipal(t.principal, p.min, p.max);
    const expected = date(
      input.expectedDisbursementDate ?? input.submittedOnDate ?? this.db.today(),
      "expectedDisbursementDate",
      input.dateFormat,
    );
    const firstDue =
      input.repaymentsStartingFromDate === undefined
        ? undefined
        : date(input.repaymentsStartingFromDate, "repaymentsStartingFromDate", input.dateFormat);
    const allocation = allocate(t, expected, 0, firstDue);
    return { t, expected, firstDue, allocation, currency: p.currency };
  }
  calculateSchedule(input: LoanPreview) {
    const { t, expected, allocation, currency } = this.prepare(input);
    return scheduleView(t, currency, expected, allocation);
  }
  apply(input: LoanApplication) {
    return this.db.tx(() => {
      const { t, expected, firstDue } = this.prepare(input);
      const a = this.accounts.insert((id) => {
        const base = accountStart(this.db, id, input, this.clients.activeSince(input.clientId));
        requireThat(
          expected >= base.submitted,
          "Disbursement must follow submission.",
          "expectedDisbursementDate",
        );
        return { ...base, terms: t, proposed: t.principal, expected, firstDue };
      });
      return result(a.id, { clientId: a.parentId, loanId: a.id, resourceExternalId: a.externalId });
    });
  }
  approve(id: number, input: ActionInput = {}) {
    return this.command(id, "approve", input);
  }
  disburse(id: number, input: ActionInput = {}) {
    return this.command(id, "disburse", input);
  }
  command(id: number, command: string, input: ActionInput = {}) {
    return this.db.tx(() => {
      const cmd = command.toLowerCase();
      const a = this.accounts.get(id);
      const p = this.products.get(a.productId),
        c = p.currency;
      if (cmd === "disburse") {
        state(a.status === 200, "Only an approved loan can be disbursed.");
        this.clients.activeSince(a.parentId);
        const when = this.db.when(
          input.actualDisbursementDate ?? input.transactionDate,
          "actualDisbursementDate",
          input.dateFormat,
          a.approved,
        );
        requireThat(
          input.transactionAmount === undefined || units(input.transactionAmount, c) === a.terms.principal,
          "Disburse the approved principal in a single transaction.",
        );
        allocate(a.terms, when, 0, a.firstDue);
        a.activated = when;
        a.status = 300;
        this.accounts.save(a);
        const value = a.terms.principal;
        const tx = this.payments.insert((txId) => ({
          id: txId,
          parentId: a.id,
          type: 1,
          date: when,
          value,
          principal: value,
          interest: 0,
          balance: value,
          note: optional(input.note, "note"),
        }));
        if (p.accountingRule === 2)
          this.ledger.book(
            "L" + tx.id,
            when,
            c,
            [
              { gl: p.portfolio, debit: true, value },
              { gl: p.cash, debit: false, value },
            ],
            { origin: { loanId: a.id, loanTransactionId: tx.id } },
          );
        return result(a.id, {
          loanId: a.id,
          clientId: a.parentId,
          transactionId: "L" + tx.id,
          changes: { actualDisbursementDate: parts(when) },
        });
      }
      if (cmd === "undodisbursal" || cmd === "undodisbursement") {
        state(a.status === 300, "Only an active loan can undo disbursement.");
        const active = this.payments.all(a.id).filter((t) => !t.reversed);
        state(active.length === 1 && active[0]!.type === 1, "Reverse all repayments first.");
        const tx = active[0]!;
        this.payments.save({ ...tx, reversed: true });
        if (p.accountingRule === 2) this.ledger.reverseBatch("L" + tx.id, tx.date);
        a.status = 200;
        delete a.activated;
      } else {
        transition(this.db, a, cmd, input);
        if (cmd === "approve") {
          const principal =
            input.approvedLoanAmount === undefined
              ? a.proposed
              : units(input.approvedLoanAmount, c, "approvedLoanAmount");
          checkPrincipal(principal, Math.max(p.min, a.terms.count), a.proposed);
          a.terms.principal = principal;
          allocate(a.terms, a.expected, 0, a.firstDue);
        }
        if (cmd === "undoapproval") a.terms.principal = a.proposed;
      }
      this.accounts.save(a);
      return result(a.id, {
        clientId: a.parentId,
        loanId: a.id,
        changes: { status: accountStatus(a.status, true) },
      });
    });
  }
  delete(id: number) {
    return this.db.tx(() => {
      const a = this.accounts.get(id);
      state(a.status === 100, "Only a pending loan application can be deleted.");
      this.accounts.remove(a.id);
      return result(a.id, { loanId: a.id, clientId: a.parentId });
    });
  }
  repay(id: number, input: TransactionInput) {
    return this.payment(id, input);
  }
  /** @internal */
  payment(id: number, input: TransactionInput, transferId?: number) {
    return this.db.tx(() => {
      const a = this.accounts.get(id);
      state(a.status === 300 && a.activated, "Repayments require an active loan.");
      const p = this.products.get(a.productId);
      const tx = this.payments.all(a.id).filter((t) => !t.reversed);
      const when = this.db.when(
        input.transactionDate,
        "transactionDate",
        input.dateFormat,
        tx.at(-1)?.date ?? a.activated,
      );
      const value = units(input.transactionAmount, p.currency);
      const next = allocate(a.terms, a.activated, checked(paid(tx) + value), a.firstDue);
      const balance = a.terms.principal - next.principalPaid;
      // The last active posting carries the principal balance before this repayment.
      const principal = (tx.at(-1)?.balance ?? a.terms.principal) - balance;
      const interest = value - principal;
      const saved = this.payments.insert((txId) => ({
        id: txId,
        parentId: a.id,
        type: 2,
        date: when,
        value,
        principal,
        interest,
        balance,
        transferId,
        externalId: optional(input.externalId, "externalId"),
        note: optional(input.note, "note"),
      }));
      if (p.accountingRule === 2) {
        const lines: Posting[] = [{ gl: transferId ? 6 : p.cash, debit: true, value }];
        if (principal) lines.push({ gl: p.portfolio, debit: false, value: principal });
        if (interest) lines.push({ gl: p.income, debit: false, value: interest });
        this.ledger.book("L" + saved.id, when, p.currency, lines, {
          origin: { loanId: a.id, loanTransactionId: saved.id },
        });
      }
      if (!balance && next.interestPaid === next.interestCharged) {
        a.status = 600;
        a.closed = when;
        this.accounts.save(a);
      }
      return result(saved.id, {
        loanId: a.id,
        clientId: a.parentId,
        resourceExternalId: saved.externalId,
        transactionId: "L" + saved.id,
      });
    });
  }
  reverse(id: number, transactionId: number) {
    return this.db.tx(() => {
      const a = this.accounts.get(id);
      const tx = this.payments.get(transactionId);
      if (tx.parentId !== a.id) missing("loantransaction", transactionId);
      state(
        !tx.reversed && tx.type === 2 && !tx.transferId,
        "This transaction cannot be reversed independently.",
      );
      state(
        this.payments.all(a.id).findLast((t) => !t.reversed)?.id === tx.id,
        "Reverse the latest repayment first.",
      );
      this.clients.activeSince(a.parentId);
      this.payments.save({ ...tx, reversed: true });
      if (this.products.get(a.productId).accountingRule === 2) this.ledger.reverseBatch("L" + tx.id, tx.date);
      a.status = 300;
      delete a.closed;
      this.accounts.save(a);
      return result(tx.id, { loanId: a.id, clientId: a.parentId, changes: { reversed: true } });
    });
  }
  adjust(id: number, transactionId: number, input: TransactionInput) {
    return this.db.tx(() => {
      const c = this.products.get(this.accounts.get(id).productId).currency;
      const value = units(input.transactionAmount, c, "transactionAmount", true);
      const reversed = this.reverse(id, transactionId);
      return value === 0 ? reversed : this.repay(id, input);
    });
  }
  private txView(t: LoanTx, p: LoanProduct) {
    const disbursed = t.type === 1,
      c = p.currency;
    return {
      id: t.id,
      loanId: t.parentId,
      externalId: t.externalId,
      type: {
        ...(disbursed
          ? enumValue(1, "loanTransactionType.disbursement", "Disbursement")
          : enumValue(2, "loanTransactionType.repayment", "Repayment")),
        disbursement: disbursed,
        repayment: !disbursed,
      },
      date: parts(t.date),
      currency: c,
      amount: amount(t.value, c),
      principalPortion: amount(t.principal, c),
      interestPortion: amount(t.interest, c),
      feeChargesPortion: 0,
      penaltyChargesPortion: 0,
      outstandingLoanBalance: amount(t.balance, c),
      manuallyReversed: t.reversed ?? false,
      reversed: t.reversed ?? false,
      note: t.note,
      transferId: t.transferId,
    };
  }
  transaction(id: number, transactionId: number | string) {
    const a = this.accounts.get(id);
    const t =
      typeof transactionId === "string"
        ? this.payments.external(transactionId)
        : this.payments.get(transactionId);
    if (t.parentId !== a.id) missing("loantransaction", transactionId);
    return this.txView(t, this.products.get(a.productId));
  }
  private repaymentState(id: number) {
    const a = this.accounts.get(id);
    const p = this.products.get(a.productId);
    const tx = this.payments.all(a.id);
    const start = a.activated ?? a.expected;
    const allocation = allocate(a.terms, start, paid(tx), a.firstDue);
    return { a, p, tx, start, allocation };
  }
  /** One consistent snapshot in requested loan order, then installment order. */
  repaymentRows(loan: number | readonly number[]): RepaymentRow[] {
    const ids = Array.isArray(loan) ? Array.from(loan, (id) => int(id, "id")) : [int(loan, "id")];
    if (!ids.length) return [];
    return this.db.tx(() => {
      if (ids.length === 1) {
        const { a, p, allocation } = this.repaymentState(ids[0]!);
        return installmentRows(a, p, allocation);
      }
      const accounts = new Map<number, Loan>();
      const productIds = new Set<number>();
      for (const a of this.accounts.matching("id", ids)) {
        accounts.set(a.id, a);
        productIds.add(a.productId);
      }
      for (const id of ids) if (!accounts.has(id)) missing("loan", id);
      const products = new Map<number, LoanProduct>();
      for (const p of this.products.matching("id", [...productIds])) products.set(p.id, p);
      const totals = new Map<number, number>();
      for (const tx of this.payments.matching("parent", ids)) {
        if (tx.reversed || tx.type !== 2) continue;
        totals.set(tx.parentId, checked((totals.get(tx.parentId) ?? 0) + tx.value));
      }
      const rows: RepaymentRow[] = [];
      for (const id of ids) {
        const a = accounts.get(id)!;
        const p = products.get(a.productId) ?? missing("loanproduct", a.productId);
        const allocation = allocate(a.terms, a.activated ?? a.expected, totals.get(id), a.firstDue);
        rows.push(...installmentRows(a, p, allocation));
      }
      return rows;
    }, false);
  }
  get(id: number) {
    const { a, p, tx, start, allocation } = this.repaymentState(id);
    const c = p.currency;
    const schedule = scheduleView(a.terms, c, start, allocation);
    const principalOutstanding = a.terms.principal - allocation.principalPaid;
    const interestOutstanding = allocation.interestCharged - allocation.interestPaid;
    const today = this.db.today();
    const overdue = a.activated
      ? sum(
          allocation.periods
            .filter((r) => r.due < today)
            .map((r) => r.principal + r.interest - r.principalPaid - r.interestPaid),
        )
      : 0;
    const client = this.clients.get(a.parentId);
    return {
      id: a.id,
      accountNo: a.accountNo,
      externalId: a.externalId,
      loanProductId: p.id,
      loanProductName: p.name,
      clientId: a.parentId,
      clientName: client.displayName,
      clientExternalId: client.externalId,
      clientOfficeId: 1,
      status: accountStatus(a.status, true),
      timeline: {
        ...timeline(a, true),
        expectedDisbursementDate: parts(a.expected),
        expectedMaturityDate: schedule.periods.at(-1)!.dueDate,
      },
      currency: c,
      ...termsView(a.terms, c),
      proposedPrincipal: amount(a.proposed, c),
      approvedPrincipal: a.approved ? amount(a.terms.principal, c) : undefined,
      summary: {
        currency: c,
        principalDisbursed: a.activated ? amount(a.terms.principal, c) : 0,
        principalPaid: schedule.totalPrincipalPaid,
        principalOutstanding: amount(principalOutstanding, c),
        interestCharged: schedule.totalInterestCharged,
        interestPaid: schedule.totalInterestPaid,
        interestOutstanding: amount(interestOutstanding, c),
        totalExpectedRepayment: schedule.totalRepaymentExpected,
        totalRepayment: schedule.totalRepayment,
        totalOutstanding: schedule.totalOutstanding,
        totalOverdue: amount(overdue, c),
        inArrears: overdue > 0,
      },
      repaymentSchedule: schedule,
      transactions: tx.map((t) => this.txView(t, p)),
    };
  }
  byExternalId(value: string) {
    return this.get(this.accounts.external(value).id);
  }
  list(clientId?: number) {
    return this.accounts.all(clientId).map((a) => this.get(a.id));
  }
}
