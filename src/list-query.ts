import { int, requireThat } from "./errors.js";

export type Json = Record<string, unknown>;

export type Query = URLSearchParams;

export function page<T extends object>(items: T[], q: Query) {
  const offset = int(q.get("offset") ?? 0, "offset", 0);
  const limit = int(q.get("limit") ?? 200, "limit", 0, 10000);
  const order = q.get("orderBy") ?? "id";
  requireThat(
    ["id", "accountNo", "displayName", "firstname", "lastname", "name", "transactionDate", "glCode"].includes(
      order,
    ),
    "Unsupported sort field.",
    "orderBy",
  );
  const sort = (q.get("sortOrder") ?? "asc").toLowerCase();
  requireThat(sort === "asc" || sort === "desc", "Sort order must be asc or desc.", "sortOrder");
  function field(row: T): number | string {
    const value = (row as Json)[order];
    if (Array.isArray(value)) return Date.UTC(Number(value[0]), Number(value[1]) - 1, Number(value[2]));
    return typeof value === "number" ? value : String(value ?? "");
  }
  const sorted = items.sort((a, b) => {
    const left = field(a),
      right = field(b);
    return (left < right ? -1 : left > right ? 1 : 0) * (sort === "desc" ? -1 : 1);
  });
  return {
    totalFilteredRecords: sorted.length,
    pageItems: sorted.slice(offset, limit ? offset + limit : undefined),
  };
}

export function filter<
  T extends { id: number; accountNo: string; externalId?: string; status: { id: number; value: string } },
>(items: T[], q: Query) {
  return items.filter((row) => {
    const status = q.get("status");
    if (status && status !== String(row.status.id) && status.toLowerCase() !== row.status.value.toLowerCase())
      return false;
    for (const key of ["externalId", "accountNo", "firstname", "lastname", "displayName", "mobileNo"]) {
      const filterKey = key === "firstname" ? "firstName" : key === "lastname" ? "lastName" : key;
      const value = q.get(filterKey) ?? q.get(key);
      if (value !== null && value !== (row as Json)[key]) return false;
    }
    return true;
  });
}

export function select<T extends object>(row: T, q: Query) {
  const data: Json = { ...row } as Json;
  const associations = (q.get("associations") ?? "").split(",").map((s) => s.trim().toLowerCase());
  for (const key of ["transactions", "repaymentSchedule"]) {
    if (!associations.includes("all") && !associations.includes(key.toLowerCase())) delete data[key];
  }
  return data;
}

export function qualifier(segments: string[], external: (value: string) => { id: number }) {
  if (segments[0] === "external-id") {
    segments.shift();
    const value = segments.shift();
    requireThat(value, "An external ID is required.", "externalId");
    return external(value).id;
  }
  return int(segments.shift(), "id");
}
