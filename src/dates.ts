import { requireThat, int } from "./errors.js";
export type DateInput = string | readonly [number, number, number];
export interface Format {
  dateFormat?: string;
  locale?: string;
}
const months = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const pad = (n: number) => String(n).padStart(2, "0");
function iso(year: number, month: number, day: number, field: string): string {
  requireThat(
    Number.isInteger(year) &&
      year >= 1000 &&
      year <= 9999 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= new Date(Date.UTC(year, month, 0)).getUTCDate(),
    "A valid calendar date is required.",
    field,
  );
  return year + "-" + pad(month) + "-" + pad(day);
}
export function date(value: unknown, field = "transactionDate", format?: string): string {
  if (Array.isArray(value) && value.length === 3)
    return iso(int(value[0], field), int(value[1], field), int(value[2], field), field);
  requireThat(typeof value === "string" && value.length <= 50, "A date is required.", field);
  const s = value.trim();
  const standard = /^(\d{4})-(\d\d?)-(\d\d?)$/.exec(s);
  if (standard) return iso(Number(standard[1]), Number(standard[2]), Number(standard[3]), field);
  const named = /^(\d\d?)[ -]([A-Za-z]+)[ -](\d{4})$/.exec(s);
  if (named) {
    const name = named[2]!.toLowerCase();
    return iso(
      +named[3]!,
      months.findIndex((m) => name === m || name === m.slice(0, 3)) + 1,
      +named[1]!,
      field,
    );
  }
  const numeric = /^(\d\d?)([./-])(\d\d?)\2(\d{4})$/.exec(s);
  if (numeric) {
    const us = typeof format === "string" && format.startsWith("M");
    return iso(+numeric[4]!, Number(numeric[us ? 1 : 3]), Number(numeric[us ? 3 : 1]), field);
  }
  requireThat(false, "Use an ISO date or a supported Fineract date format.", field);
}
export function parts(s: string): [number, number, number] {
  return [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))];
}
export function days(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86400000;
}
export function plus(start: string | readonly [number, number, number], n: number, unit: number): string {
  const [y, m, d] = typeof start === "string" ? parts(start) : start;
  if (unit === 0 || unit === 1) {
    const next = new Date(Date.UTC(y, m - 1, d + n * (unit === 1 ? 7 : 1)));
    return iso(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), "dueDate");
  }
  const offset = m - 1 + n * (unit === 3 ? 12 : 1);
  const year = y + Math.floor(offset / 12),
    month = (offset % 12) + 1;
  return iso(year, month, Math.min(d, new Date(Date.UTC(year, month, 0)).getUTCDate()), "dueDate");
}
export function chronological(when: string, earliest: string | undefined, latest?: string): string {
  requireThat(
    (!earliest || when >= earliest) && (!latest || when <= latest),
    "The date is outside the permitted timeline.",
    "transactionDate",
    "error.msg.date.out.of.range",
  );
  return when;
}
