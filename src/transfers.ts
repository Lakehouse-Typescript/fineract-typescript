import { type Savings } from "./savings.js";
import { type Loans } from "./loans.js";
import { type DateInput, type Format, parts } from "./dates.js";
import { int, office, optional, requireThat } from "./errors.js";
import { type Amount, type Currency, amount, units } from "./money.js";
import { type Store, Table, type Entity, result } from "./storage.js";

export interface TransferInput extends Format {
  fromOfficeId?: number;
  toOfficeId?: number;
  fromClientId?: number;
  toClientId?: number;
  fromAccountId: number;
  toAccountId: number;
  fromAccountType?: 2;
  toAccountType?: 1 | 2;
  transferAmount: Amount;
  transferDate?: DateInput;
  transferDescription?: string;
  externalId?: string;
}
interface Transfer extends Entity {
  from: number;
  to: number;
  toType: number;
  date: string;
  value: number;
  currency: Currency;
  description?: string;
  out: number;
  incoming: number;
}
export class Transfers {
  private readonly rows: Table<Transfer>;
  /** @internal */
  constructor(
    private readonly db: Store,
    private readonly savings: Savings,
    private readonly loans: Loans,
  ) {
    this.rows = new Table(db, "transfer");
  }
  create(input: TransferInput) {
    return this.db.tx(() => {
      office(input.fromOfficeId);
      office(input.toOfficeId);
      requireThat(
        int(input.fromAccountType ?? 2, "fromAccountType") === 2,
        "The funding account must be a savings account.",
      );
      const toType = int(input.toAccountType ?? 2, "toAccountType", 1, 2);
      const from = this.savings.get(input.fromAccountId);
      const target = toType === 1 ? this.loans.get(input.toAccountId) : this.savings.get(input.toAccountId);
      requireThat(toType !== 2 || from.id !== target.id, "Choose two different accounts.", "toAccountId");
      requireThat(
        from.currency.code === target.currency.code,
        "Both accounts must use the same currency.",
        "toAccountId",
      );
      requireThat(
        input.fromClientId === undefined || int(input.fromClientId, "fromClientId") === from.clientId,
        "Source client mismatch.",
        "fromClientId",
      );
      requireThat(
        input.toClientId === undefined || int(input.toClientId, "toClientId") === target.clientId,
        "Destination client mismatch.",
        "toClientId",
      );
      const rule = this.savings.getProduct(from.productId).accountingRule.id;
      const destinationRule =
        "loanProductId" in target
          ? this.loans.getProduct(target.loanProductId).accountingRule.id
          : this.savings.getProduct(target.productId).accountingRule.id;
      requireThat(rule === destinationRule, "Both accounts must share an accounting rule.");
      const when = this.db.when(input.transferDate, "transferDate", input.dateFormat);
      const description = optional(input.transferDescription, "transferDescription");
      const transaction = {
        transactionDate: when,
        transactionAmount: input.transferAmount,
        note: description,
      };
      const t = this.rows.insert((id) => {
        const outgoing = this.savings.transact(from.id, transaction, 2, id);
        const incoming =
          toType === 1
            ? this.loans.payment(target.id, transaction, id)
            : this.savings.transact(target.id, transaction, 1, id);
        return {
          id,
          from: from.id,
          to: target.id,
          toType,
          date: when,
          currency: from.currency,
          value: units(input.transferAmount, from.currency, "transferAmount"),
          description,
          externalId: optional(input.externalId, "externalId"),
          out: outgoing.resourceId,
          incoming: incoming.resourceId,
        };
      });
      return result(t.id, {
        resourceExternalId: t.externalId,
        savingsId: t.from,
        loanId: toType === 1 ? t.to : undefined,
      });
    });
  }
  private view(t: Transfer) {
    return {
      id: t.id,
      externalId: t.externalId,
      fromAccount: { id: t.from },
      toAccount: { id: t.to },
      fromAccountType: { id: 2, value: "Savings Account" },
      toAccountType: { id: t.toType, value: t.toType === 1 ? "Loan Account" : "Savings Account" },
      currency: t.currency,
      transferDate: parts(t.date),
      transferAmount: amount(t.value, t.currency),
      transferDescription: t.description,
      fromTransaction: { id: t.out },
      toTransaction: { id: t.incoming },
    };
  }
  get(id: number) {
    return this.view(this.rows.get(id));
  }
  list() {
    return this.rows.all().map((t) => this.view(t));
  }
}
