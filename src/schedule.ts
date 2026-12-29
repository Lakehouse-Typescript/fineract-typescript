import { enumValue } from "./common.js";
import { parts, plus } from "./dates.js";
import { flag, int, requireThat, supported } from "./errors.js";
import { type Amount, type Currency, amount, checked, rate, round, units, PERCENT } from "./money.js";

export interface LoanTerms {
  principal?: Amount;
  numberOfRepayments?: number;
  repaymentEvery?: number;
  repaymentFrequencyType?: number;
  interestRatePerPeriod?: Amount;
  interestRateFrequencyType?: number;
  interestType?: number;
  amortizationType?: number;
  interestCalculationPeriodType?: number;
  loanTermFrequency?: number;
  loanTermFrequencyType?: number;
  isInterestRecalculationEnabled?: boolean;
  transactionProcessingStrategyCode?: string;
  multiDisburseLoan?: boolean;
}
export interface Terms {
  principal: number;
  count: number;
  every: number;
  frequency: number;
  rate: number;
  rateFrequency: number;
  interest: number;
  amortization: number;
}
export function terms(input: LoanTerms, c: Currency, defaults?: Terms): Terms {
  supported(flag(input.isInterestRecalculationEnabled), "isInterestRecalculationEnabled");
  supported(flag(input.multiDisburseLoan), "multiDisburseLoan");
  supported(
    input.interestCalculationPeriodType !== undefined && Number(input.interestCalculationPeriodType) !== 1,
    "interestCalculationPeriodType",
  );
  const t = {
    principal:
      input.principal === undefined && defaults ? defaults.principal : units(input.principal, c, "principal"),
    count: int(input.numberOfRepayments ?? defaults?.count ?? 1, "numberOfRepayments", 1, 600),
    every: int(input.repaymentEvery ?? defaults?.every ?? 1, "repaymentEvery", 1, 365),
    frequency: int(input.repaymentFrequencyType ?? defaults?.frequency ?? 2, "repaymentFrequencyType", 0, 3),
    rate:
      input.interestRatePerPeriod === undefined && defaults
        ? defaults.rate
        : rate(input.interestRatePerPeriod ?? 0, "interestRatePerPeriod"),
    rateFrequency: int(
      input.interestRateFrequencyType ?? defaults?.rateFrequency ?? 2,
      "interestRateFrequencyType",
      0,
      3,
    ),
    interest: int(input.interestType ?? defaults?.interest ?? 0, "interestType", 0, 1),
    amortization: int(input.amortizationType ?? defaults?.amortization ?? 1, "amortizationType", 0, 1),
  };
  requireThat(
    t.principal >= t.count,
    "Each installment requires at least one minor unit of principal.",
    "principal",
  );
  if (input.loanTermFrequency !== undefined) {
    const term = int(input.loanTermFrequency, "loanTermFrequency");
    const freq = int(input.loanTermFrequencyType ?? t.frequency, "loanTermFrequencyType", 0, 3);
    requireThat(
      term * perYear(t.frequency) === t.every * t.count * perYear(freq),
      "Loan term must agree with the repayment schedule.",
      "loanTermFrequency",
    );
  }
  return t;
}
const perYear = (unit: number) => [365, 52, 12, 1][unit]!;
function frequency(unit: number, prefix: string) {
  const name = ["Days", "Weeks", "Months", "Years"][unit]!;
  return enumValue(unit, prefix + "." + name.toLowerCase(), name);
}
export function termsView(t: Terms, c: Currency) {
  return {
    principal: amount(t.principal, c),
    numberOfRepayments: t.count,
    repaymentEvery: t.every,
    repaymentFrequencyType: frequency(t.frequency, "repaymentFrequency"),
    interestRatePerPeriod: t.rate / 1e6,
    annualInterestRate: (t.rate * perYear(t.rateFrequency)) / 1e6,
    interestRateFrequencyType: frequency(t.rateFrequency, "interestRateFrequency"),
    interestType:
      t.interest === 0
        ? enumValue(0, "interestType.declining.balance", "Declining Balance")
        : enumValue(1, "interestType.flat", "Flat"),
    amortizationType:
      t.amortization === 0
        ? enumValue(0, "amortizationType.equal.principal", "Equal principal payments")
        : enumValue(1, "amortizationType.equal.installments", "Equal installments"),
    interestCalculationPeriodType: enumValue(
      1,
      "interestCalculationPeriodType.same.as.repayment.period",
      "Same as repayment period",
    ),
  };
}
interface Installment {
  from: string;
  due: string;
  principal: number;
  interest: number;
  balance: number;
  principalPaid: number;
  interestPaid: number;
}
export function allocate(t: Terms, start: string, paid = 0, firstDue?: string) {
  const numerator = BigInt(t.rate) * BigInt(perYear(t.rateFrequency) * t.every);
  const denominator = PERCENT * BigInt(perYear(t.frequency));
  let installment = 0;
  // Compute the annuity as a ratio, so even long schedules have one rounding step.
  if (numerator > 0n && t.interest === 0 && t.amortization === 1) {
    const growth = (denominator + numerator) ** BigInt(t.count);
    installment = round(
      BigInt(t.principal) * numerator * growth,
      denominator * (growth - denominator ** BigInt(t.count)),
    );
  }
  const fixedPrincipal = installment ? 0 : round(BigInt(t.principal), BigInt(t.count));
  const fixedInterest =
    t.interest === 1 || numerator === 0n ? round(BigInt(t.principal) * numerator, denominator) : undefined;
  let balance = t.principal,
    from = start,
    unapplied = paid,
    interestCharged = 0,
    interestPaid = 0;
  const anchor = parts(firstDue ?? start);
  const periods: Installment[] = [];
  for (let i = 1; i <= t.count; i++) {
    const due = plus(anchor, t.every * (firstDue ? i - 1 : i), t.frequency);
    requireThat(due > from, "First repayment must follow disbursement.", "repaymentsStartingFromDate");
    const interest = fixedInterest ?? round(BigInt(balance) * numerator, denominator);
    const remaining = t.count - i;
    const nominal = installment ? installment - interest : fixedPrincipal;
    const principal = remaining === 0 ? balance : Math.min(balance - remaining, Math.max(1, nominal));
    balance -= principal;
    const paidInterest = Math.min(unapplied, interest);
    unapplied -= paidInterest;
    const paidPrincipal = Math.min(unapplied, principal);
    unapplied -= paidPrincipal;
    interestCharged = checked(interestCharged + interest);
    interestPaid += paidInterest;
    periods.push({
      from,
      due,
      interest,
      principal,
      balance,
      principalPaid: paidPrincipal,
      interestPaid: paidInterest,
    });
    from = due;
  }
  requireThat(
    unapplied === 0,
    "Repayment exceeds the outstanding balance.",
    "transactionAmount",
    "error.msg.loan.overpayment",
    403,
  );
  return {
    periods,
    paid,
    principalPaid: paid - interestPaid,
    interestPaid,
    interestCharged,
    total: checked(t.principal + interestCharged),
  };
}
export function scheduleView(t: Terms, c: Currency, start: string, allocation: ReturnType<typeof allocate>) {
  const asMoney = (n: number) => amount(n, c);
  const { total, paid } = allocation;
  const periods = allocation.periods.map((p, i) => {
    const due = p.interest + p.principal,
      settled = p.principalPaid + p.interestPaid;
    return {
      period: i + 1,
      fromDate: parts(p.from),
      dueDate: parts(p.due),
      complete: due === settled,
      principalOriginalDue: asMoney(p.principal),
      principalDue: asMoney(p.principal),
      principalPaid: asMoney(p.principalPaid),
      principalOutstanding: asMoney(p.principal - p.principalPaid),
      principalLoanBalanceOutstanding: asMoney(p.balance),
      interestOriginalDue: asMoney(p.interest),
      interestDue: asMoney(p.interest),
      interestPaid: asMoney(p.interestPaid),
      interestOutstanding: asMoney(p.interest - p.interestPaid),
      feeChargesDue: 0,
      penaltyChargesDue: 0,
      totalDueForPeriod: asMoney(due),
      totalPaidForPeriod: asMoney(settled),
      totalOutstandingForPeriod: asMoney(due - settled),
    };
  });
  return {
    currency: c,
    loanTermInDays: (Date.parse(allocation.periods.at(-1)!.due) - Date.parse(start)) / 86400000,
    totalPrincipalDisbursed: asMoney(t.principal),
    totalPrincipalExpected: asMoney(t.principal),
    totalPrincipalPaid: asMoney(allocation.principalPaid),
    totalInterestCharged: asMoney(allocation.interestCharged),
    totalInterestPaid: asMoney(allocation.interestPaid),
    totalRepaymentExpected: asMoney(total),
    totalRepayment: asMoney(paid),
    totalOutstanding: asMoney(total - paid),
    periods: [
      {
        period: 0,
        dueDate: parts(start),
        principalDisbursed: asMoney(t.principal),
        principalLoanBalanceOutstanding: asMoney(t.principal),
        totalDueForPeriod: 0,
        totalPaidForPeriod: 0,
        totalOutstandingForPeriod: 0,
      },
      ...periods,
    ],
  };
}
