import { type Fineract } from "./index.js";
import { FineractError, flag, int, missing, requireThat } from "./errors.js";
import { parts } from "./dates.js";
import { currency } from "./money.js";
import type { JournalFilter } from "./ledger.js";

type Json = Record<string, unknown>;
type Query = URLSearchParams;
const office = {
  id: 1,
  name: "Head Office",
  nameDecorated: "Head Office",
  hierarchy: ".",
  openingDate: [1970, 1, 1],
};
function num(q: Query, key: string) {
  const v = q.get(key);
  return v === null ? undefined : int(v, key);
}
function page<T extends object>(items: T[], q: Query) {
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
function filter<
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
function select<T extends object>(row: T, q: Query) {
  const data: Json = { ...row } as Json;
  const associations = (q.get("associations") ?? "").split(",").map((s) => s.trim().toLowerCase());
  for (const key of ["transactions", "repaymentSchedule"]) {
    if (!associations.includes("all") && !associations.includes(key.toLowerCase())) delete data[key];
  }
  return data;
}
function unknownCommand(): never {
  throw new FineractError(
    400,
    "error.msg.invalid.command",
    "Unknown or missing command for this resource.",
    "command",
  );
}
function qualifier(segments: string[], external: (value: string) => { id: number }) {
  if (segments[0] === "external-id") {
    segments.shift();
    const value = segments.shift();
    requireThat(value, "An external ID is required.", "externalId");
    return external(value).id;
  }
  return int(segments.shift(), "id");
}
// The request boundary validates each field in the same command used by embedded callers.
export function route(bank: Fineract, method: string, segments: string[], q: Query, body: Json): unknown {
  const get = method === "GET",
    post = method === "POST",
    put = method === "PUT",
    del = method === "DELETE";
  const cmd = (q.get("command") ?? "").toLowerCase();
  const path = [...segments];
  const kind = path.shift();
  const input = <T>() => body as T;
  const { clients, savings, loans, ledger, transfers } = bank;
  if (get && kind === "offices" && (!path.length || (path.length === 1 && path[0] === "1")))
    return path.length ? office : [office];
  if (get && kind === "businessdate" && !path.length)
    return [{ type: "BUSINESS_DATE", date: parts(bank.businessDate) }];
  if (get && kind === "currencies" && !path.length) {
    const selected = bank.store.currencies();
    return {
      selectedCurrencyOptions: selected,
      currencyOptions: [
        ...selected,
        ...["USD", "EUR", "GBP", "INR", "JPY", "KES", "KWD"]
          .filter((code) => !selected.some((s) => s.code === code))
          .map((code) => currency(code)),
      ],
    };
  }
  if (kind === "clients") {
    if (!path.length) {
      if (get) return page(q.has("officeId") && num(q, "officeId") !== 1 ? [] : filter(clients.list(), q), q);
      if (post && !cmd) return clients.create(input());
      if (post) unknownCommand();
    }
    if (get && path.length === 1 && path[0] === "template")
      return {
        officeId: 1,
        officeOptions: [office],
        activationDate: parts(bank.businessDate),
        savingsProductOptions: savings.listProducts(),
      };
    if (path.length) {
      const id = qualifier(path, (x) => clients.byExternalId(x));
      if (get && path.length === 1 && path[0] === "accounts") return bank.clientAccounts(id);
      if (!path.length) {
        if (get) return clients.get(id);
        if (put) return clients.update(id, input());
        if (del) return clients.delete(id);
        if (post) {
          if (cmd === "activate") return clients.activate(id, input());
          if (cmd === "close") return clients.close(id, input());
          unknownCommand();
        }
      }
    }
  }
  if (kind === "loanproducts" || kind === "savingsproducts") {
    const loan = kind === "loanproducts";
    if (!path.length) {
      if (get) return loan ? loans.listProducts() : savings.listProducts();
      if (post && !cmd) return loan ? loans.createProduct(input()) : savings.createProduct(input());
      if (post) unknownCommand();
    }
    if (get && path.length === 1) {
      if (path[0] === "template")
        return {
          currencyOptions: ["USD", "EUR", "GBP", "INR", "JPY", "KES", "KWD"].map((code) => currency(code)),
          accountingRuleOptions: [
            { id: 1, value: "NONE" },
            { id: 2, value: "CASH BASED" },
          ],
        };
      const id = int(path[0], "productId");
      return loan ? loans.getProduct(id) : savings.getProduct(id);
    }
  }
  if (kind === "loans" || kind === "savingsaccounts") {
    const isLoan = kind === "loans",
      service = isLoan ? loans : savings;
    if (!path.length) {
      if (get) {
        const all = isLoan
          ? loans.list(num(q, "clientId")).map((a) => select(a, q))
          : savings.list(num(q, "clientId")).map((a) => select(a, q));
        const items = all.filter(
          (a) =>
            (!q.has("externalId") || a.externalId === q.get("externalId")) &&
            (!q.has("accountNo") || a.accountNo === q.get("accountNo")) &&
            (!q.has("status") || String((a.status as { id: number }).id) === q.get("status")),
        );
        return page(items, q);
      }
      if (post) {
        if (isLoan && cmd === "calculateloanschedule") return loans.calculateSchedule(input());
        if (cmd) unknownCommand();
        return isLoan ? loans.apply(input()) : savings.apply(input());
      }
    }
    if (get && path.length === 1 && path[0] === "template") {
      const clientId = num(q, "clientId"),
        productId = num(q, "productId");
      return {
        ...(productId ? service.getProduct(productId) : {}),
        clientId,
        clientName: clientId ? clients.get(clientId).displayName : undefined,
        productId,
        productOptions: service.listProducts(),
        submittedOnDate: parts(bank.businessDate),
      };
    }
    if (path.length) {
      const id = qualifier(path, (v) => service.byExternalId(v));
      if (!path.length) {
        if (get) return select(service.get(id), q);
        if (del) return service.delete(id);
        if (post) return service.command(id, cmd, input());
      }
      if (path.at(0) === "transactions") {
        path.shift();
        if (!path.length) {
          if (get) {
            if (!isLoan) return savings.get(id).transactions;
            const number = int(q.get("page") ?? 0, "page", 0),
              size = int(q.get("size") ?? 20, "size", 1, 10000);
            const types = q.getAll("excludedTypes").flatMap((v) => v.toLowerCase().split(","));
            const items = loans
              .get(id)
              .transactions.filter(
                (t) => !types.includes(t.type.value.toLowerCase()) && !types.includes(String(t.type.id)),
              );
            const sort = q.get("sort") ?? "id,asc";
            requireThat(
              /^(?:date|id)(?:,(?:asc|desc))?$/i.test(sort),
              "Sort transactions by date or id.",
              "sort",
            );
            if (/,desc$/i.test(sort)) items.reverse();
            const content = items.slice(number * size, (number + 1) * size);
            const totalPages = Math.ceil(items.length / size);
            return {
              content,
              number,
              size,
              numberOfElements: content.length,
              totalElements: items.length,
              totalPages,
              first: number === 0,
              last: number + 1 >= totalPages,
              empty: !content.length,
            };
          }
          if (post) {
            if (isLoan && cmd === "repayment") return loans.repay(id, input());
            if (!isLoan && cmd === "deposit") return savings.deposit(id, input());
            if (!isLoan && cmd === "withdrawal") return savings.withdraw(id, input());
            unknownCommand();
          }
        }
        if (get && path.length === 1 && path[0] === "template") {
          const account = service.get(id);
          return {
            accountId: id,
            currency: account.currency,
            date: parts(bank.businessDate),
            transactionDate: parts(bank.businessDate),
          };
        }
        if (path.length) {
          const txId = qualifier(path, (s) => service.transaction(id, s));
          if (!path.length) {
            if (get) return service.transaction(id, txId);
            if (post) {
              if (cmd === "reverse" || cmd === "undo") return service.reverse(id, txId);
              if (isLoan && (!cmd || cmd === "adjust")) return loans.adjust(id, txId, input());
              unknownCommand();
            }
          }
        }
      }
    }
  }
  if (kind === "glaccounts") {
    if (!path.length) {
      if (get) return ledger.listAccounts().filter((a) => !q.has("type") || a.type.id === num(q, "type"));
      if (post && !cmd) return ledger.createAccount(input());
    }
    if (get && path.length === 1) return ledger.account(int(path[0], "glAccountId"));
  }
  if (kind === "journalentries") {
    if (!path.length) {
      if (get) {
        const criteria: JournalFilter = {
          glAccountId: num(q, "glAccountId"),
          loanId: num(q, "loanId"),
          savingsId: num(q, "savingsId"),
          currencyCode: q.get("currencyCode") ?? undefined,
          transactionId: q.get("transactionId") ?? undefined,
          fromDate: q.get("fromDate") ?? undefined,
          toDate: q.get("toDate") ?? undefined,
          dateFormat: q.get("dateFormat") ?? undefined,
        };
        const manual = flag(q.get("manualEntriesOnly") ?? false);
        const rows = q.has("officeId") && num(q, "officeId") !== 1 ? [] : ledger.list(criteria);
        return page(manual ? rows.filter((e) => e.manualEntry) : rows, q);
      }
      if (post && !cmd) return ledger.post(input());
    }
    if (path.length === 1) {
      if (get) return ledger.get(int(path[0], "journalEntryId"));
      if (post && cmd === "reverse") return ledger.reverse(path[0]!, input());
    }
  }
  if (kind === "accounttransfers") {
    if (!path.length) {
      if (get) return page(transfers.list(), q);
      if (post && !cmd) return transfers.create(input());
    }
    if (get && path.length === 1) return transfers.get(int(path[0], "transferId"));
  }
  if (get && kind === "trialbalance" && !path.length)
    return ledger.trialBalance(q.get("currencyCode") ?? "USD", q.get("asOf") ?? undefined);
  return missing("route", method + " /" + segments.join("/"));
}
