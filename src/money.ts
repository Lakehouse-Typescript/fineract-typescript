import { int, requireThat, text } from "./errors.js";

export type Amount = number | string;
export interface CurrencyInput {
  currencyCode: string;
  digitsAfterDecimal?: number;
}
export interface Currency {
  code: string;
  decimalPlaces: number;
  inMultiplesOf: number;
  name: string;
  nameCode: string;
  displayLabel: string;
}
const names: Record<string, string> = {
  USD: "US Dollar",
  EUR: "Euro",
  INR: "Indian Rupee",
  GBP: "Pound Sterling",
  JPY: "Yen",
  KES: "Kenyan Shilling",
  KWD: "Kuwaiti Dinar",
};
export function currency(code: unknown, scale?: unknown): Currency {
  const value = text(code, "currencyCode", 3).toUpperCase();
  requireThat(/^[A-Z]{3}$/.test(value), "Use a three-letter currency code.", "currencyCode");
  const decimalPlaces = int(
    scale ?? (value === "JPY" ? 0 : value === "KWD" ? 3 : 2),
    "digitsAfterDecimal",
    0,
    6,
  );
  const name = names[value] ?? value;
  return {
    code: value,
    decimalPlaces,
    inMultiplesOf: 1,
    name,
    nameCode: "currency." + value,
    displayLabel: name + " [" + value + "]",
  };
}
// Reserving two decimal digits below MAX_SAFE_INTEGER keeps JSON amounts round-trippable.
export function checked(n: number | bigint): number {
  const v = Number(n);
  requireThat(
    Number.isSafeInteger(v) && Math.abs(v) <= 999_999_999_999_999,
    "Amount exceeds the supported range.",
    "amount",
    "error.msg.amount.range",
  );
  return v;
}
export function sum(values: readonly number[]): number {
  return checked(values.reduce((a, v) => a + BigInt(v), 0n));
}
export function scaled(value: unknown, digits: number, field: string, allowZero = false): number {
  requireThat(typeof value === "number" || typeof value === "string", "A decimal amount is required.", field);
  const raw = String(value).trim();
  requireThat(raw.length <= 64 && /^\d+(?:\.\d+)?$/.test(raw), "Use a nonnegative decimal amount.", field);
  const [whole, frac = ""] = raw.split(".");
  requireThat(
    !/[1-9]/.test(frac.slice(digits)),
    field + " has too many decimal places.",
    field,
    "error.msg.amount.precision",
  );
  const units = checked(BigInt(whole! + frac.slice(0, digits).padEnd(digits, "0")));
  requireThat(allowZero || units > 0, field + " must be positive.", field, "error.msg.amount.positive");
  return units;
}
export function units(value: unknown, c: Currency, field = "transactionAmount", allowZero = false): number {
  return scaled(value, c.decimalPlaces, field, allowZero);
}
export function amount(n: number, c: Currency): number {
  return checked(n) / 10 ** c.decimalPlaces;
}
export function rate(value: unknown, field: string): number {
  return int(scaled(value, 6, field, true), field, 0, 1_000_000_000);
}
export const PERCENT = 100_000_000n;
/** Round once at the currency boundary, using ties-to-even. */
export function round(n: bigint, d: bigint): number {
  requireThat(n >= 0n && d > 0n, "Invalid rounding input.");
  const q = n / d,
    r = n % d;
  return checked(q + (r * 2n > d || (r * 2n === d && q % 2n === 1n) ? 1n : 0n));
}
