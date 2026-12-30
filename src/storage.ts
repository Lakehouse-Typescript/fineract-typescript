import { DatabaseSync } from "node:sqlite";
import { chronological, date } from "./dates.js";
import { currency, type Currency } from "./money.js";
import { FineractError, int, missing, requireThat, text } from "./errors.js";

export interface FineractOptions {
  /** Each tenant has independent IDs, accounts, journals and retry keys. */
  tenant?: string;
  /** Use a SQLite filename to reopen the same books later. */
  database?: string;
  /** Pin the calendar for reproducible runs. Defaults to today's UTC date. */
  businessDate?: string;
}
export interface Entity {
  id: number;
  externalId?: string;
  parentId?: number;
}
export interface Result {
  officeId: number;
  resourceId: number | string;
  clientId?: number;
  savingsId?: number;
  loanId?: number;
  resourceExternalId?: string;
  transactionId?: string;
  changes?: Record<string, unknown>;
}
export function result<T extends number | string>(
  resourceId: T,
  extra: Omit<Result, "resourceId" | "officeId"> = {},
): Result & { resourceId: T } {
  return { officeId: 1, resourceId, ...extra };
}
type Row = Record<string, unknown>;
export class Store {
  readonly tenant: string;
  readonly sql: DatabaseSync;
  private readonly asOf?: string;
  private depth = 0;
  constructor(options: FineractOptions) {
    this.tenant = text(options.tenant ?? "default", "tenant", 80);
    if (options.businessDate !== undefined) this.asOf = date(options.businessDate, "businessDate");
    this.sql = new DatabaseSync(options.database ?? ":memory:");
    this.sql.exec(
      "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
    );
    this.sql.exec(
      [
        "CREATE TABLE IF NOT EXISTS ft_records (tenant TEXT NOT NULL, kind TEXT NOT NULL, id INTEGER NOT NULL, external TEXT, unique_key TEXT, parent INTEGER, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY(tenant,kind,id), UNIQUE(tenant,kind,external), UNIQUE(tenant,kind,unique_key)) STRICT",
        "CREATE INDEX IF NOT EXISTS ft_parent ON ft_records(tenant,kind,parent,id)",
        "CREATE TABLE IF NOT EXISTS ft_sequence (tenant TEXT NOT NULL,kind TEXT NOT NULL,seq INTEGER NOT NULL, PRIMARY KEY(tenant,kind)) STRICT",
        "CREATE TABLE IF NOT EXISTS ft_currency (tenant TEXT NOT NULL,code TEXT NOT NULL,digits INTEGER NOT NULL,PRIMARY KEY(tenant,code)) STRICT",
        "CREATE TABLE IF NOT EXISTS ft_retry (tenant TEXT NOT NULL, retry_key TEXT NOT NULL, request TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(tenant,retry_key)) STRICT",
      ].join(";"),
    );
  }
  today() {
    return this.asOf ?? new Date().toISOString().slice(0, 10);
  }
  when(value: unknown, field: string, format?: string, min?: string) {
    return chronological(date(value ?? this.today(), field, format), min, this.today());
  }
  tx<T>(fn: () => T, write = true): T {
    const nested = this.depth > 0;
    const name = "ft_level_" + this.depth;
    this.sql.exec(nested ? "SAVEPOINT " + name : write ? "BEGIN IMMEDIATE" : "BEGIN");
    this.depth++;
    try {
      const response = fn();
      requireThat(
        !(response && typeof (response as { then?: unknown }).then === "function"),
        "Transactions must be synchronous.",
      );
      this.sql.exec(nested ? "RELEASE " + name : "COMMIT");
      return response;
    } catch (error) {
      this.sql.exec(nested ? "ROLLBACK TO " + name + "; RELEASE " + name : "ROLLBACK");
      throw error;
    } finally {
      this.depth--;
    }
  }
  next(kind: string): number {
    const row = this.sql
      .prepare(
        "INSERT INTO ft_sequence VALUES(?,?,1) ON CONFLICT(tenant,kind) DO UPDATE SET seq=seq+1 RETURNING seq",
      )
      .get(this.tenant, kind)!;
    return Number(row.seq);
  }
  currency(code: unknown, digits?: number, register = false): Currency {
    const k = currency(code).code;
    const previous = this.sql
      .prepare("SELECT digits FROM ft_currency WHERE tenant=? AND code=?")
      .get(this.tenant, k);
    const c = currency(k, digits ?? previous?.digits);
    requireThat(
      !previous || previous.digits === c.decimalPlaces,
      "Currency precision must match the existing ledger.",
      "digitsAfterDecimal",
    );
    if (register && !previous)
      this.sql.prepare("INSERT INTO ft_currency VALUES(?,?,?)").run(this.tenant, k, c.decimalPlaces);
    return c;
  }
  currencies() {
    return this.sql
      .prepare("SELECT code,digits FROM ft_currency WHERE tenant=? ORDER BY code")
      .all(this.tenant)
      .map((r) => currency(r.code, r.digits));
  }
  run<T>(key: string | undefined, signature: string, operation: () => T): { body: T; cached: boolean } {
    return this.tx(() => {
      if (key !== undefined) {
        key = text(key, "Idempotency-Key", 128);
        const previous = this.sql
          .prepare("SELECT request,response FROM ft_retry WHERE tenant=? AND retry_key=?")
          .get(this.tenant, key);
        if (previous) {
          requireThat(
            previous.request === signature,
            "This retry key already belongs to a different request.",
            "Idempotency-Key",
            "error.msg.idempotency.conflict",
            409,
          );
          return { body: JSON.parse(String(previous.response)) as T, cached: true };
        }
      }
      const body = operation();
      if (key !== undefined)
        this.sql
          .prepare("INSERT INTO ft_retry VALUES(?,?,?,?)")
          .run(this.tenant, key, signature, JSON.stringify(body));
      return { body, cached: false };
    });
  }
  close() {
    this.sql.close();
  }
}

export class Table<T extends Entity> {
  constructor(
    private readonly db: Store,
    private readonly kind: string,
    private readonly key?: (value: T) => string,
  ) {}
  private parse(row: Row): T {
    return JSON.parse(String(row.body)) as T;
  }
  get(id: number): T {
    const row = this.db.sql
      .prepare("SELECT body FROM ft_records WHERE tenant=? AND kind=? AND id=?")
      .get(this.db.tenant, this.kind, int(id, "id"));
    return row ? this.parse(row) : missing(this.kind, id);
  }
  external(value: string): T {
    const row = this.db.sql
      .prepare("SELECT body FROM ft_records WHERE tenant=? AND kind=? AND external=?")
      .get(this.db.tenant, this.kind, text(value, "externalId"));
    return row ? this.parse(row) : missing(this.kind, value);
  }
  all(parent?: number): T[] {
    const q =
      "SELECT body FROM ft_records WHERE tenant=? AND kind=?" +
      (parent === undefined ? "" : " AND parent=?") +
      " ORDER BY id";
    const stmt = this.db.sql.prepare(q);
    return (
      parent === undefined ? stmt.all(this.db.tenant, this.kind) : stmt.all(this.db.tenant, this.kind, parent)
    ).map((row) => this.parse(row));
  }
  /** Use one bound JSON array for any number of keys. Shared and repeated IDs match once. */
  *matching(field: "id" | "parent", ids: readonly number[]): Iterable<T> {
    const query = this.db.sql.prepare(
      "SELECT body FROM ft_records WHERE tenant=? AND kind=? AND " +
        field +
        " IN (SELECT value FROM json_each(?))",
    );
    for (const row of query.iterate(this.db.tenant, this.kind, JSON.stringify(ids))) yield this.parse(row);
  }
  insert(make: (id: number) => T): T {
    const item = make(this.db.next(this.kind));
    return this.save(item);
  }
  save(item: T): T {
    try {
      this.db.sql
        .prepare(
          "INSERT INTO ft_records VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant,kind,id) DO UPDATE SET external=excluded.external,unique_key=excluded.unique_key,parent=excluded.parent,body=excluded.body",
        )
        .run(
          this.db.tenant,
          this.kind,
          item.id,
          item.externalId ?? null,
          this.key?.(item) ?? null,
          item.parentId ?? null,
          JSON.stringify(item),
        );
      return item;
    } catch (e) {
      if (e instanceof Error && e.message.includes("UNIQUE constraint failed")) {
        const field = e.message.includes(".external") ? "externalId" : "code";
        throw new FineractError(
          409,
          "error.msg." + this.kind + ".duplicate",
          "A " + this.kind + " with this " + field + " already exists.",
          field,
        );
      }
      throw e;
    }
  }
  remove(id: number) {
    this.db.sql
      .prepare("DELETE FROM ft_records WHERE tenant=? AND kind=? AND id=?")
      .run(this.db.tenant, this.kind, id);
  }
}
