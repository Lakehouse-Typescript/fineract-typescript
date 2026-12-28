import { enumValue } from "./common.js";
import { date, parts, type DateInput, type Format } from "./dates.js";
import { flag, int, missing, office, optional, requireThat, state, text } from "./errors.js";
import { amount, checked, sum, units, type Amount, type Currency } from "./money.js";
import { type Entity, type Store, result, Table } from "./storage.js";

export interface GLAccountInput {
  name: string;
  glCode: string;
  type: number;
  usage?: number;
  manualEntriesAllowed?: boolean;
  description?: string;
}
export interface JournalLine {
  glAccountId: number;
  amount: Amount;
  comments?: string;
}
export interface JournalInput extends Format {
  currencyCode: string;
  transactionDate?: DateInput;
  officeId?: number;
  debits: JournalLine[];
  credits: JournalLine[];
  comments?: string;
  referenceNumber?: string;
}
export interface JournalFilter extends Format {
  loanId?: number;
  savingsId?: number;
  transactionId?: string;
  glAccountId?: number;
  currencyCode?: string;
  fromDate?: DateInput;
  toDate?: DateInput;
}
interface GL extends Entity {
  name: string;
  glCode: string;
  type: number;
  manualEntriesAllowed: boolean;
  description?: string;
}
interface Origin {
  loanId?: number;
  savingsId?: number;
  loanTransactionId?: number;
  savingTransactionId?: number;
}
interface JournalContext {
  origin?: Origin;
  manual?: boolean;
  referenceNumber?: string;
  reversalOf?: string;
}
interface Entry extends Entity {
  origin?: Origin;
  parentId: number;
  batch: string;
  date: string;
  debit: boolean;
  units: number;
  currency: Currency;
  manual: boolean;
  comments?: string;
  referenceNumber?: string;
  reversed?: boolean;
  reversalOf?: string;
}
export interface Posting {
  gl: number;
  debit: boolean;
  value: number;
  comments?: string;
}
const names = ["", "ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"];
const chart: [string, string, number][] = [
  ["1000", "Cash", 1],
  ["1100", "Loan portfolio", 1],
  ["2000", "Savings control", 2],
  ["4000", "Interest on loans", 4],
  ["5000", "Interest on savings", 5],
  ["1200", "Transfer clearing", 1],
];
function accountType(id: number) {
  return enumValue(id, "accountType." + names[id]!.toLowerCase(), names[id]!);
}
function addTo(balance: number, e: Entry, gl: GL) {
  const debitNormal = gl.type === 1 || gl.type === 5;
  return checked(balance + (debitNormal === e.debit ? e.units : -e.units));
}
export class Ledger {
  private readonly accounts: Table<GL>;
  private readonly entries: Table<Entry>;
  /** @internal */
  constructor(private readonly db: Store) {
    this.accounts = new Table(db, "glaccount", (a) => a.glCode);
    this.entries = new Table(db, "journalentry");
    db.tx(() => {
      if (this.accounts.all().length === 0) {
        for (const [glCode, name, type] of chart)
          this.accounts.insert((id) => ({ id, glCode, name, type, manualEntriesAllowed: true }));
      }
    });
  }
  createAccount(input: GLAccountInput) {
    return this.db.tx(() => {
      requireThat(int(input.usage ?? 1, "usage") === 1, "Only detail accounts accept postings.", "usage");
      const item = this.accounts.insert((id) => ({
        id,
        glCode: text(input.glCode, "glCode", 45),
        name: text(input.name, "name"),
        type: int(input.type, "type", 1, 5),
        description: optional(input.description, "description"),
        manualEntriesAllowed: flag(input.manualEntriesAllowed, true),
      }));
      return result(item.id);
    });
  }
  /** @internal */
  checkAccount(id: number, kind: number): number {
    const gl = this.accounts.get(id);
    requireThat(
      gl.type === kind,
      "Expected a " + names[kind] + " account for " + gl.glCode + ".",
      "glAccountId",
    );
    return gl.id;
  }
  account(id: number) {
    const a = this.accounts.get(id);
    const values = new Map<string, { currency: Currency; units: number }>();
    for (const e of this.entries.all(a.id)) {
      const v = values.get(e.currency.code) ?? { currency: e.currency, units: 0 };
      v.units = addTo(v.units, e, a);
      values.set(e.currency.code, v);
    }
    const balances = [...values.values()].map((b) => ({
      currency: b.currency,
      balance: amount(b.units, b.currency),
    }));
    return {
      ...a,
      type: accountType(a.type),
      usage: enumValue(1, "accountUsage.detail", "DETAIL"),
      disabled: false,
      organizationRunningBalance: balances.length <= 1 ? (balances[0]?.balance ?? 0) : undefined,
      balances,
    };
  }
  listAccounts() {
    return this.accounts.all().map((a) => this.account(a.id));
  }
  /** @internal */
  book(
    batch: string,
    when: string,
    c: Currency,
    lines: Posting[],
    { origin, manual = false, referenceNumber, reversalOf }: JournalContext = {},
  ) {
    const debits = sum(lines.filter((l) => l.debit).map((l) => l.value));
    const credits = sum(lines.filter((l) => !l.debit).map((l) => l.value));
    requireThat(
      debits > 0 && debits === credits,
      "Total debits must equal total credits.",
      "credits",
      "error.msg.journalentry.unbalanced",
    );
    for (const line of lines) {
      requireThat(line.value > 0, "Every journal entry must be positive.", "amount");
      const gl = this.accounts.get(line.gl);
      state(!manual || gl.manualEntriesAllowed, "This GL account only accepts automated entries.");
      this.entries.insert((id) => ({
        id,
        parentId: gl.id,
        batch,
        date: when,
        currency: c,
        units: line.value,
        debit: line.debit,
        manual,
        origin,
        referenceNumber,
        comments: line.comments,
        reversalOf,
      }));
    }
    return batch;
  }
  post(input: JournalInput) {
    return this.db.tx(() => {
      office(input.officeId);
      const c = this.db.currency(input.currencyCode, undefined, true);
      const when = this.db.when(input.transactionDate, "transactionDate", input.dateFormat);
      const lines = (items: JournalLine[], debit: boolean): Posting[] => {
        requireThat(
          Array.isArray(items) && items.length > 0 && items.length <= 1000,
          "Provide between 1 and 1000 lines per side.",
        );
        return items.map((item) => ({
          gl: int(item?.glAccountId, "glAccountId"),
          value: units(item?.amount, c, "amount"),
          debit,
          comments: optional(item?.comments ?? input.comments, "comments"),
        }));
      };
      const batch = "M" + this.db.next("manual");
      this.book(batch, when, c, [...lines(input.debits, true), ...lines(input.credits, false)], {
        manual: true,
        referenceNumber: optional(input.referenceNumber, "referenceNumber"),
      });
      return result(batch, { transactionId: batch });
    });
  }
  /** @internal */
  reverseBatch(batch: string, when: string, manual = false) {
    const entries = this.entries.all().filter((e) => e.batch === batch);
    const first = entries[0] ?? missing("journaltransaction", batch);
    state(first.manual === manual, "Reverse account transactions through their originating account.");
    state(!first.reversed && !first.reversalOf, "This journal has already been reversed.");
    requireThat(when >= first.date, "The reversal date must follow the original posting.");
    for (const e of entries) this.entries.save({ ...e, reversed: true });
    return this.book(
      "R" + batch,
      when,
      first.currency,
      entries.map((e) => ({
        gl: e.parentId,
        value: e.units,
        debit: !e.debit,
        comments: "Reversal of " + batch,
      })),
      { manual, referenceNumber: first.referenceNumber, reversalOf: batch, origin: first.origin },
    );
  }
  reverse(transactionId: string, input: Format & { transactionDate?: DateInput; officeId?: number } = {}) {
    return this.db.tx(() => {
      office(input.officeId);
      const batch = this.reverseBatch(
        text(transactionId, "transactionId"),
        this.db.when(input.transactionDate, "transactionDate", input.dateFormat),
        true,
      );
      return result(batch, { transactionId: batch });
    });
  }
  private view(e: Entry, gl: GL) {
    return {
      id: e.id,
      officeId: 1,
      officeName: "Head Office",
      ...e.origin,
      transactionId: e.batch,
      transactionDate: parts(e.date),
      currency: e.currency,
      currencyCode: e.currency.code,
      glAccountId: gl.id,
      glAccountCode: gl.glCode,
      glAccountName: gl.name,
      glAccountType: accountType(gl.type),
      entryType: e.debit
        ? enumValue(2, "journalEntryType.debit", "DEBIT")
        : enumValue(1, "journalEntryType.credit", "CREDIT"),
      amount: amount(e.units, e.currency),
      manualEntry: e.manual,
      reversed: e.reversed ?? false,
      reversalOf: e.reversalOf,
      comments: e.comments,
      referenceNumber: e.referenceNumber,
    };
  }
  get(id: number) {
    const entry = this.entries.get(id);
    return this.view(entry, this.accounts.get(entry.parentId));
  }
  list(filter: JournalFilter = {}) {
    const from = filter.fromDate ? date(filter.fromDate, "fromDate", filter.dateFormat) : "";
    const to = filter.toDate ? date(filter.toDate, "toDate", filter.dateFormat) : "9999-12-31";
    const accounts = new Map(this.accounts.all().map((a) => [a.id, a]));
    return this.entries
      .all(filter.glAccountId)
      .filter(
        (e) =>
          e.date >= from &&
          e.date <= to &&
          (filter.loanId === undefined || filter.loanId === e.origin?.loanId) &&
          (filter.savingsId === undefined || filter.savingsId === e.origin?.savingsId) &&
          (!filter.transactionId || filter.transactionId === e.batch) &&
          (!filter.currencyCode || filter.currencyCode === e.currency.code),
      )
      .map((e) => this.view(e, accounts.get(e.parentId)!));
  }
  trialBalance(currencyCode: string, asOf?: DateInput) {
    const c = this.db.currency(currencyCode);
    const cutoff = asOf ? date(asOf, "asOf") : this.db.today();
    const accounts = this.accounts.all();
    const totals = new Map(
      accounts.map((a) => [a.id, { glAccountId: a.id, glCode: a.glCode, name: a.name, debit: 0, credit: 0 }]),
    );
    for (const e of this.entries.all())
      if (e.date <= cutoff && e.currency.code === c.code) {
        const row = totals.get(e.parentId)!;
        const field = e.debit ? "debit" : "credit";
        row[field] = checked(row[field] + e.units);
      }
    const list = [...totals.values()];
    const debit = sum(list.map((r) => r.debit)),
      credit = sum(list.map((r) => r.credit));
    return {
      currency: c,
      asOf: parts(cutoff),
      totalDebits: amount(debit, c),
      totalCredits: amount(credit, c),
      balanced: debit === credit,
      accounts: list.map((r) => ({
        ...r,
        debit: amount(r.debit, c),
        credit: amount(r.credit, c),
        netDebit: amount(r.debit - r.credit, c),
      })),
    };
  }
}
