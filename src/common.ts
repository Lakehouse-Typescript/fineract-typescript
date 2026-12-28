import { type DateInput, type Format, parts } from "./dates.js";
import { int, optional, requireThat, state, supported, text } from "./errors.js";
import { type Currency, type CurrencyInput, type Amount } from "./money.js";
import { type Store, type Entity } from "./storage.js";

export interface TransactionInput extends Format {
  transactionAmount: Amount;
  transactionDate?: DateInput;
  externalId?: string;
  note?: string;
  paymentTypeId?: number;
}
export interface ActionInput extends Format {
  approvedOnDate?: DateInput;
  activatedOnDate?: DateInput;
  activationDate?: DateInput;
  closedOnDate?: DateInput;
  closureDate?: DateInput;
  closureReasonId?: number;
  rejectedOnDate?: DateInput;
  withdrawnOnDate?: DateInput;
  transactionDate?: DateInput;
  note?: string;
  approvedLoanAmount?: Amount;
  actualDisbursementDate?: DateInput;
  transactionAmount?: Amount;
  postedOnDate?: DateInput;
  interestPostingDate?: DateInput;
  postInterestAsOn?: DateInput;
  withdrawBalance?: boolean;
}
export interface ApplicationInput extends Format {
  clientId: number;
  productId: number;
  submittedOnDate?: DateInput;
  externalId?: string;
  accountNo?: string;
  charges?: unknown[];
}
export interface ProductInput extends CurrencyInput, Format {
  name: string;
  shortName: string;
  description?: string;
  accountingRule?: number;
  charges?: unknown[];
  inMultiplesOf?: number;
}
export interface BaseProduct extends Entity {
  name: string;
  shortName: string;
  description?: string;
  currency: Currency;
  accountingRule: number;
}
export interface Account extends Entity {
  parentId: number;
  productId: number;
  accountNo: string;
  status: number;
  submitted: string;
  approved?: string;
  activated?: string;
  closed?: string;
}
export function enumValue(id: number, code: string, value: string) {
  return { id, code, value };
}
export function accountStatus(id: number, loan = false) {
  const prefix = loan ? "loanStatusType." : "savingsAccountStatusType.";
  const values: Record<number, [string, string]> = {
    100: ["submitted.and.pending.approval", "Submitted and pending approval"],
    200: ["approved", "Approved"],
    300: ["active", "Active"],
    400: [loan ? "withdrawn.by.client" : "withdrawn.by.applicant", "Withdrawn"],
    500: ["rejected", "Rejected"],
    600: loan ? ["closed.obligations.met", "Closed (obligations met)"] : ["closed", "Closed"],
  };
  const [code, value] = values[id]!;
  return {
    ...enumValue(id, prefix + code, value),
    submittedAndPendingApproval: id === 100,
    approved: id === 200,
    active: id === 300,
    withdrawnByApplicant: id === 400,
    withdrawnByClient: id === 400,
    rejected: id === 500,
    closed: id === 600,
    closedObligationsMet: loan && id === 600,
  };
}
export function accountStart(db: Store, id: number, input: ApplicationInput, activeSince: string): Account {
  supported(
    input.charges !== undefined && (!Array.isArray(input.charges) || input.charges.length),
    "charges",
  );
  return {
    id,
    parentId: int(input.clientId, "clientId"),
    productId: int(input.productId, "productId"),
    accountNo: optional(input.accountNo, "accountNo") ?? String(id).padStart(9, "0"),
    externalId: optional(input.externalId, "externalId"),
    status: 100,
    submitted: db.when(input.submittedOnDate, "submittedOnDate", input.dateFormat, activeSince),
  };
}
export function transition(db: Store, account: Account, command: string, input: ActionInput) {
  if (command === "undoapproval") {
    state(account.status === 200, "Only an approved application can return to pending.");
    account.status = 100;
    delete account.approved;
    return;
  }
  state(account.status === 100, "This command requires a pending application.");
  if (command === "approve") {
    account.approved = db.when(input.approvedOnDate, "approvedOnDate", input.dateFormat, account.submitted);
    account.status = 200;
  } else {
    const reject = command === "reject";
    requireThat(
      reject || command === "withdrawnbyapplicant" || command === "withdrawnbyclient",
      "Unknown account command.",
      "command",
    );
    const field = reject ? "rejectedOnDate" : "withdrawnOnDate";
    account.closed = db.when(input[field], field, input.dateFormat, account.submitted);
    account.status = reject ? 500 : 400;
  }
}
export function timeline(a: Account, loan = false) {
  return {
    submittedOnDate: parts(a.submitted),
    approvedOnDate: a.approved ? parts(a.approved) : undefined,
    [loan ? "actualDisbursementDate" : "activatedOnDate"]: a.activated ? parts(a.activated) : undefined,
    [a.status === 500 ? "rejectedOnDate" : a.status === 400 ? "withdrawnOnDate" : "closedOnDate"]: a.closed
      ? parts(a.closed)
      : undefined,
  };
}
export function product(db: Store, id: number, input: ProductInput): BaseProduct {
  supported(
    input.charges !== undefined && (!Array.isArray(input.charges) || input.charges.length),
    "charges",
  );
  supported(input.inMultiplesOf != null && Number(input.inMultiplesOf) > 1, "inMultiplesOf");
  return {
    id,
    name: text(input.name, "name"),
    shortName: text(input.shortName, "shortName", 12),
    description: optional(input.description, "description"),
    currency: db.currency(input.currencyCode, input.digitsAfterDecimal, true),
    accountingRule: int(input.accountingRule ?? 2, "accountingRule", 1, 2),
  };
}
export function productView(p: BaseProduct) {
  return {
    id: p.id,
    name: p.name,
    shortName: p.shortName,
    description: p.description,
    currency: p.currency,
    accountingRule: enumValue(
      p.accountingRule,
      p.accountingRule === 2 ? "accountingRuleType.cash" : "accountingRuleType.none",
      p.accountingRule === 2 ? "CASH BASED" : "NONE",
    ),
  };
}
export function checkName(items: BaseProduct[], name: string) {
  requireThat(
    !items.some((p) => p.name.toLowerCase() === name.toLowerCase()),
    "Product name must be unique.",
    "name",
    "error.msg.product.duplicate",
    409,
  );
}
