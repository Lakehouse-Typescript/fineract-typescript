import { type Clients } from "./clients.js";
import {
  type Account,
  type ProductInput,
  type ApplicationInput,
  type ActionInput,
  type TransactionInput,
  type BaseProduct,
  accountStatus,
  accountStart,
  transition,
  timeline,
  product,
  productView,
  checkName,
  enumValue,
} from "./common.js";
import { days, parts, plus, type DateInput } from "./dates.js";
import { flag, int, missing, optional, requireThat, state, supported } from "./errors.js";
import { type Ledger } from "./ledger.js";
import { amount, checked, PERCENT, rate, round, sum, units, type Amount } from "./money.js";
import { type Store, type Entity, Table, result } from "./storage.js";

export interface SavingsProductInput extends ProductInput {
  nominalAnnualInterestRate?: Amount;
  minRequiredOpeningBalance?: Amount;
  enforceMinRequiredBalance?: boolean;
  minRequiredBalance?: Amount;
  allowOverdraft?: boolean;
  interestCalculationDaysInYearType?: number;
  interestCalculationType?: number;
  interestCompoundingPeriodType?: number;
  interestPostingPeriodType?: number;
  savingsReferenceAccountId?: number;
  savingsControlAccountId?: number;
  interestOnSavingsAccountId?: number;
}
interface SavingsProduct extends BaseProduct {
  annualRate: number;
  opening: number;
  minimum: number;
  yearDays: number;
  cash: number;
  control: number;
  expense: number;
}
interface SavingsTx extends Entity {
  parentId: number;
  type: 1 | 2 | 3;
  date: string;
  value: number;
  balance: number;
  reversed?: boolean;
  note?: string;
  transferId?: number;
  opening?: boolean;
}
export interface SavingsApplication extends ApplicationInput {
  minRequiredOpeningBalance?: Amount;
}
interface SavingsAccount extends Account {
  opening: number;
}
function reduced(tx: SavingsTx) {
  return tx.type === 2 ? -tx.value : tx.value;
}
function balance(tx: SavingsTx[]) {
  return sum(tx.filter((t) => !t.reversed).map(reduced));
}
export class Savings {
  private readonly products: Table<SavingsProduct>;
  private readonly accounts: Table<SavingsAccount>;
  private readonly payments: Table<SavingsTx>;
  /** @internal */
  constructor(
    private readonly db: Store,
    private readonly clients: Clients,
    private readonly ledger: Ledger,
  ) {
    this.products = new Table(db, "savingsproduct", (p) => p.shortName.toLowerCase());
    this.accounts = new Table(db, "savings", (a) => a.accountNo);
    this.payments = new Table(db, "savingstransaction");
  }
  createProduct(input: SavingsProductInput) {
    return this.db.tx(() => {
      supported(flag(input.allowOverdraft), "allowOverdraft");
      supported(
        input.interestCalculationType != null && Number(input.interestCalculationType) !== 1,
        "interestCalculationType",
      );
      const p = this.products.insert((id) => {
        const base = product(this.db, id, input);
        checkName(this.products.all(), base.name);
        const c = base.currency;
        const yearDays = int(
          input.interestCalculationDaysInYearType ?? 365,
          "interestCalculationDaysInYearType",
        );
        requireThat([360, 365, 366].includes(yearDays), "Choose a 360, 365 or 366 day interest year.");
        const enabled = flag(input.enforceMinRequiredBalance, input.minRequiredBalance !== undefined);
        return {
          ...base,
          annualRate: rate(input.nominalAnnualInterestRate ?? 0, "nominalAnnualInterestRate"),
          opening: units(input.minRequiredOpeningBalance ?? 0, c, "minRequiredOpeningBalance", true),
          minimum: enabled ? units(input.minRequiredBalance ?? 0, c, "minRequiredBalance", true) : 0,
          yearDays,
          cash: this.ledger.checkAccount(input.savingsReferenceAccountId ?? 1, 1),
          control: this.ledger.checkAccount(input.savingsControlAccountId ?? 3, 2),
          expense: this.ledger.checkAccount(input.interestOnSavingsAccountId ?? 5, 5),
        };
      });
      return result(p.id);
    });
  }
  private productView(p: SavingsProduct) {
    return {
      ...productView(p),
      nominalAnnualInterestRate: p.annualRate / 1e6,
      minRequiredOpeningBalance: amount(p.opening, p.currency),
      enforceMinRequiredBalance: p.minimum > 0,
      minRequiredBalance: amount(p.minimum, p.currency),
      allowOverdraft: false,
      interestCalculationDaysInYearType: enumValue(
        p.yearDays,
        "daysInYearType." + p.yearDays,
        String(p.yearDays),
      ),
      savingsReferenceAccountId: p.cash,
      savingsControlAccountId: p.control,
      interestOnSavingsAccountId: p.expense,
    };
  }
  getProduct(id: number) {
    return this.productView(this.products.get(id));
  }
  listProducts() {
    return this.products.all().map((p) => this.productView(p));
  }
  apply(input: SavingsApplication) {
    return this.db.tx(() => {
      const p = this.products.get(input.productId);
      const opening =
        input.minRequiredOpeningBalance === undefined
          ? p.opening
          : units(input.minRequiredOpeningBalance, p.currency, "minRequiredOpeningBalance", true);
      requireThat(
        opening >= p.opening,
        "The opening deposit is below the product minimum.",
        "minRequiredOpeningBalance",
      );
      const a = this.accounts.insert((id) => ({
        ...accountStart(this.db, id, input, this.clients.activeSince(input.clientId)),
        opening,
      }));
      return result(a.id, { savingsId: a.id, clientId: a.parentId, resourceExternalId: a.externalId });
    });
  }
  approve(id: number, input: ActionInput = {}) {
    return this.command(id, "approve", input);
  }
  activate(id: number, input: ActionInput = {}) {
    return this.command(id, "activate", input);
  }
  close(id: number, input: ActionInput = {}) {
    return this.command(id, "close", input);
  }
  command(id: number, command: string, input: ActionInput = {}) {
    return this.db.tx(() => {
      const a = this.accounts.get(id);
      const cmd = command.toLowerCase();
      if (cmd === "activate") {
        state(a.status === 200, "Approval is required before activation.");
        this.clients.activeSince(a.parentId);
        a.activated = this.db.when(
          input.activatedOnDate ?? input.activationDate,
          "activatedOnDate",
          input.dateFormat,
          a.approved,
        );
        a.status = 300;
        this.accounts.save(a);
        if (a.opening > 0) this.record(a, 1, a.opening, a.activated, {}, undefined, true);
      } else if (cmd === "close") {
        state(a.status === 300, "Only an active account can be closed.");
        const tx = this.payments.all(a.id).filter((t) => !t.reversed);
        const when = this.db.when(
          input.closedOnDate,
          "closedOnDate",
          input.dateFormat,
          tx.at(-1)?.date ?? a.activated,
        );
        const remaining = balance(tx);
        if (remaining && flag(input.withdrawBalance))
          this.record(a, 2, remaining, when, {}, undefined, false, true);
        else state(!remaining, "Withdraw the remaining balance before closing.");
        a.status = 600;
        a.closed = when;
      } else if (cmd === "postinterest" || cmd === "calculateinterest") {
        const info = this.interest(
          a,
          input.postedOnDate ?? input.interestPostingDate ?? input.postInterestAsOn ?? input.transactionDate,
          input.dateFormat,
        );
        if (cmd === "postinterest" && info.value > 0) return this.record(a, 3, info.value, info.when, {});
        return result(a.id, {
          savingsId: a.id,
          clientId: a.parentId,
          changes: { interest: amount(info.value, info.currency) },
        });
      } else transition(this.db, a, cmd, input);
      this.accounts.save(a);
      return result(a.id, {
        savingsId: a.id,
        clientId: a.parentId,
        changes: { status: accountStatus(a.status) },
      });
    });
  }
  delete(id: number) {
    return this.db.tx(() => {
      const a = this.accounts.get(id);
      state(a.status === 100, "Only pending applications can be deleted.");
      this.accounts.remove(a.id);
      return result(a.id, { savingsId: a.id, clientId: a.parentId });
    });
  }
  private interest(a: SavingsAccount, asOf?: DateInput, format?: string) {
    state(a.status === 300 && a.activated, "Interest requires an active savings account.");
    const p = this.products.get(a.productId);
    const entries = this.payments.all(a.id).filter((t) => !t.reversed);
    const when = this.db.when(asOf, "postedOnDate", format, entries.at(-1)?.date ?? a.activated);
    const prior = entries.findLast((t) => t.type === 3);
    const start = prior ? plus(prior.date, 1, 0) : a.activated;
    if (when < start) return { when, currency: p.currency, value: 0 };
    // Each change affects every closing balance from its effective date through the posting date.
    let dailyTotal = 0n;
    for (const t of entries) {
      const duration = days(t.date < start ? start : t.date, when) + 1;
      dailyTotal += BigInt(reduced(t)) * BigInt(duration);
    }
    return {
      when,
      currency: p.currency,
      value: round(dailyTotal * BigInt(p.annualRate), PERCENT * BigInt(p.yearDays)),
    };
  }
  postInterest(id: number, asOf?: DateInput) {
    return this.command(id, "postInterest", { postedOnDate: asOf });
  }
  private record(
    a: SavingsAccount,
    type: 1 | 2 | 3,
    value: number,
    when: string,
    input: Partial<TransactionInput>,
    transferId?: number,
    opening = false,
    closing = false,
  ) {
    const p = this.products.get(a.productId);
    const entries = this.payments.all(a.id).filter((t) => !t.reversed);
    const last = entries.at(-1);
    requireThat(
      !last || when >= last.date,
      "Transactions must follow the latest posting.",
      "transactionDate",
    );
    requireThat(
      closing || type === 3 || last?.type !== 3 || last.date !== when,
      "The interest posting has closed this day.",
      "transactionDate",
    );
    const next = checked(balance(entries) + (type === 2 ? -value : value));
    if (type === 2)
      requireThat(
        next >= (closing ? 0 : p.minimum),
        "Insufficient available balance.",
        "transactionAmount",
        "error.msg.insufficient.account.balance",
        403,
      );
    const tx = this.payments.insert((id) => ({
      id,
      parentId: a.id,
      type,
      value,
      date: when,
      balance: next,
      transferId,
      opening,
      externalId: optional(input.externalId, "externalId"),
      note: optional(input.note, "note"),
    }));
    const cash = transferId ? 6 : p.cash;
    if (p.accountingRule === 2)
      this.ledger.book(
        "S" + tx.id,
        when,
        p.currency,
        [
          { gl: type === 3 ? p.expense : type === 1 ? cash : p.control, value, debit: true },
          { gl: type === 2 ? cash : p.control, value, debit: false },
        ],
        { origin: { savingsId: a.id, savingTransactionId: tx.id } },
      );
    return result(tx.id, {
      savingsId: a.id,
      clientId: a.parentId,
      resourceExternalId: tx.externalId,
      transactionId: "S" + tx.id,
    });
  }
  /** @internal */
  transact(id: number, input: TransactionInput, type: 1 | 2, transferId?: number) {
    return this.db.tx(() => {
      const a = this.accounts.get(id);
      state(a.status === 300, "Transactions require an active account.");
      const p = this.products.get(a.productId);
      const when = this.db.when(input.transactionDate, "transactionDate", input.dateFormat, a.activated);
      return this.record(a, type, units(input.transactionAmount, p.currency), when, input, transferId);
    });
  }
  deposit(id: number, input: TransactionInput) {
    return this.transact(id, input, 1);
  }
  withdraw(id: number, input: TransactionInput) {
    return this.transact(id, input, 2);
  }
  reverse(id: number, transactionId: number) {
    return this.db.tx(() => {
      const a = this.accounts.get(id);
      state(a.status === 300, "Only an active account can reverse a transaction.");
      const t = this.payments.get(transactionId);
      if (t.parentId !== a.id) missing("savingstransaction", transactionId);
      state(!t.reversed && !t.transferId && !t.opening, "This transaction cannot be reversed independently.");
      state(
        this.payments.all(a.id).findLast((e) => !e.reversed)?.id === t.id,
        "Reverse the latest transaction first.",
      );
      t.reversed = true;
      this.payments.save(t);
      const p = this.products.get(a.productId);
      if (p.accountingRule === 2) this.ledger.reverseBatch("S" + t.id, t.date);
      return result(t.id, { savingsId: a.id, clientId: a.parentId, changes: { reversed: true } });
    });
  }
  private txView(t: SavingsTx, p: SavingsProduct) {
    const name = ["", "Deposit", "Withdrawal", "Interest Posting"][t.type]!;
    const code = ["", "deposit", "withdrawal", "interestPosting"][t.type]!;
    return {
      id: t.id,
      accountId: t.parentId,
      externalId: t.externalId,
      transactionType: {
        ...enumValue(t.type, "savingsAccountTransactionType." + code, name),
        deposit: t.type === 1,
        withdrawal: t.type === 2,
        interestPosting: t.type === 3,
      },
      date: parts(t.date),
      currency: p.currency,
      amount: amount(t.value, p.currency),
      runningBalance: amount(t.balance, p.currency),
      reversed: t.reversed ?? false,
      note: t.note,
      transferId: t.transferId,
    };
  }
  transaction(id: number, transactionId: number | string) {
    const a = this.accounts.get(id);
    const tx =
      typeof transactionId === "string"
        ? this.payments.external(transactionId)
        : this.payments.get(transactionId);
    if (a.id !== tx.parentId) missing("savingstransaction", transactionId);
    return this.txView(tx, this.products.get(a.productId));
  }
  get(id: number) {
    const a = this.accounts.get(id),
      p = this.products.get(a.productId),
      c = p.currency;
    const tx = this.payments.all(a.id),
      current = balance(tx);
    const total = (kind: number) =>
      amount(sum(tx.filter((t) => !t.reversed && t.type === kind).map((t) => t.value)), c);
    return {
      id: a.id,
      accountNo: a.accountNo,
      externalId: a.externalId,
      clientId: a.parentId,
      clientName: this.clients.get(a.parentId).displayName,
      savingsProductId: p.id,
      savingsProductName: p.name,
      productId: p.id,
      productName: p.name,
      currency: c,
      status: accountStatus(a.status),
      timeline: timeline(a),
      nominalAnnualInterestRate: p.annualRate / 1e6,
      minRequiredOpeningBalance: amount(a.opening, c),
      summary: {
        currency: c,
        accountBalance: amount(current, c),
        availableBalance: amount(Math.max(current - p.minimum, 0), c),
        totalDeposits: total(1),
        totalWithdrawals: total(2),
        totalInterestPosted: total(3),
      },
      transactions: tx.map((t) => this.txView(t, p)).reverse(),
    };
  }
  byExternalId(value: string) {
    return this.get(this.accounts.external(value).id);
  }
  list(clientId?: number) {
    return this.accounts.all(clientId).map((a) => this.get(a.id));
  }
}
