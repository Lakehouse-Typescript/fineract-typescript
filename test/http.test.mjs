import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFineractServer } from "../dist/server.js";
import { fixture, client, depositProduct, loanProduct, balanced } from "./helpers.mjs";

async function serve(t, engine, options = {}) {
  const errors = [];
  const server = createFineractServer(engine, { onError: (e) => errors.push(e), ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const stop = async () => {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  };
  t.after(async () => {
    await stop();
    assert.deepEqual(errors, []);
  });
  const request = async (method, path, body, headers = {}, status = 200) => {
    const response = await fetch(
      origin + (path.startsWith("/") ? path : "/fineract-provider/api/v1/" + path),
      {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    );
    const data = await response.json();
    assert.equal(response.status, status, method + " " + path + " " + JSON.stringify(data).slice(0, 240));
    if (status >= 400) assert.equal(data.httpStatusCode, String(status));
    return { data, headers: response.headers };
  };
  const get = async (path, headers = {}, status = 200) =>
    (await request("GET", path, undefined, headers, status)).data;
  const post = async (path, body = {}, headers = {}, status = 200) =>
    (await request("POST", path, body, headers, status)).data;
  return { request, get, post, stop };
}
test("client creation, update, activation, external IDs, filters and deletion over HTTP", async (t) => {
  const engine = fixture(t),
    { get, post, request } = await serve(t, engine);
  assert.equal((await get("/fineract-provider/actuator/health")).status, "UP");
  assert.equal((await get("offices"))[0].id, 1);
  assert.equal((await get("clients/template")).officeId, 1);
  const { clientId: id } = await post("clients", {
    firstname: "Amy",
    lastname: "Jones",
    externalId: "x/7",
    active: false,
    submittedOnDate: "01 March 2026",
  });
  const path = "clients/external-id/x%2F7";
  assert.equal((await get(path)).status.id, 100);
  await request("PUT", path, { firstname: "Lea", lastname: "Smith" });
  await post(path + "?command=activate", {
    activationDate: "02 March 2026",
    dateFormat: "dd MMMM yyyy",
    locale: "en",
  });
  assert.deepEqual(await get("clients/" + id + "?fields=active,displayName"), {
    active: true,
    displayName: "Lea Smith",
  });
  const pending = await post("clients", { fullname: "Community group" });
  assert.equal((await get("clients?firstName=Lea")).totalFilteredRecords, 1);
  const list = await get("clients?sortOrder=desc&limit=1&fields=id");
  assert.deepEqual(list, { totalFilteredRecords: 2, pageItems: [{ id: pending.resourceId }] });
  await request("DELETE", "clients/" + pending.resourceId);
  await get("clients/" + pending.resourceId, {}, 404);
  await post(path + "?command=close", { closureDate: "2026-03-10", closureReasonId: 1 });
  assert.deepEqual((await get(path)).timeline.closedOnDate, [2026, 3, 10]);
});
test("savings and loan workflows share the same HTTP journal, including reversals", async (t) => {
  const db = fixture(t),
    { post, get } = await serve(t, db);
  await post("clients", client);
  await post("savingsproducts", depositProduct);
  const form = {
    productId: 1,
    clientId: 1,
    submittedOnDate: "01 January 2026",
    dateFormat: "dd MMMM yyyy",
    locale: "en",
  };
  await post("savingsaccounts", { ...form, externalId: "checking" });
  const s = "savingsaccounts/external-id/checking";
  await post(s + "?command=approve", { approvedOnDate: "2026-01-01" });
  await post(s + "?command=activate", { activatedOnDate: "2026-01-02" });
  await post(s + "/transactions?command=deposit", {
    transactionAmount: "300",
    transactionDate: "2026-01-12",
    externalId: "credit-1",
  });
  const withdrawal = await post(s + "/transactions?command=withdrawal", {
    transactionAmount: "20",
    transactionDate: "2026-01-15",
  });
  assert.equal((await get(s + "/transactions/external-id/credit-1")).amount, 300);
  await post(s + "/transactions/" + withdrawal.resourceId + "?command=undo");
  assert.equal((await get(s + "?associations=transactions")).summary.accountBalance, 300);
  assert.equal((await get(s)).transactions, undefined);
  await post("loanproducts", { ...loanProduct, principal: 300, interestType: 1 });
  const application = { ...form, externalId: "loan-A", expectedDisbursementDate: "2026-01-31" };
  const preview = await post("loans?command=calculateLoanSchedule", application);
  assert.equal(preview.totalRepaymentExpected, 309);
  await post("loans", application);
  await post("loans/1?command=approve", { approvedOnDate: "2026-01-15" });
  await post("loans/1?command=disburse", { actualDisbursementDate: "2026-01-31" });
  const transfer = await post("accounttransfers", {
    fromAccountType: 2,
    toAccountType: 1,
    fromAccountId: 1,
    toAccountId: 1,
    transferAmount: 103,
    transferDate: "2026-02-28",
  });
  assert.equal((await get("accounttransfers/" + transfer.resourceId)).transferAmount, 103);
  const final = await post("loans/1/transactions?command=repayment", {
    transactionAmount: 206,
    externalId: "last",
  });
  const detail = await get("loans/external-id/loan-A?associations=all");
  assert.equal(detail.summary.totalOutstanding, 0);
  assert.equal(detail.status.id, 600);
  assert.equal(detail.repaymentSchedule.periods.length, 4);
  assert.equal(detail.transactions.length, 3);
  const paged = await get("loans/1/transactions?page=0&size=1&sort=id,desc");
  assert.equal(paged.content[0].id, final.resourceId);
  assert.equal(paged.totalElements, 3);
  assert.equal((await get("loans/1/transactions/external-id/last")).principalPortion, 200);
  assert.equal((await get("clients/1/accounts")).savingsAccounts[0].accountBalance, 197);
  const journal = await get("journalentries?transactionId=L" + final.resourceId);
  assert.equal(journal.totalFilteredRecords, 3);
  assert.equal((await get("journalentries/" + journal.pageItems[0].id)).amount, 206);
  await post("loans/1/transactions/" + final.resourceId, { transactionAmount: 0 });
  assert.equal((await get("loans/1")).summary.totalOutstanding, 206);
  assert.equal((await get("trialbalance?currencyCode=USD")).balanced, true);
  balanced(db);
});
test("parallel identical POSTs commit once, replay response bodies and detect conflicting keys", async (t) => {
  const db = fixture(t),
    { request, post } = await serve(t, db);
  const h = { "Idempotency-Key": "enroll-123" };
  const replies = await Promise.all(Array.from({ length: 12 }, () => request("POST", "clients", client, h)));
  assert.equal(replies.filter((x) => x.headers.get("X-Served-From-Cache") === "true").length, 11);
  for (const reply of replies) assert.deepEqual(reply.data, replies[0].data);
  assert.equal(db.clients.list().length, 1);
  await post("clients", { ...client, externalId: "other" }, h, 409);
  await post("clients", {}, { "Idempotency-Key": "recover" }, 400);
  await post("clients", { fullname: "Recovered" }, { "Idempotency-Key": "recover" });
  assert.equal(db.clients.list().length, 2);
});
test("database restart preserves retry receipts and keeps tenant balances separate", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ft-http-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const database = join(dir, "book.sqlite");
  const h = { "Idempotency-Key": "initial", "Fineract-Platform-TenantId": "a" };
  const first = await serve(t, fixture(t, { database, tenant: "a" }));
  const original = await first.post("clients", client, h);
  await first.stop();
  const { get, request } = await serve(t, [
    fixture(t, { database, tenant: "a" }),
    fixture(t, { database, tenant: "b" }),
  ]);
  const replay = await request(
    "POST",
    "/api/v1/clients",
    Object.fromEntries(Object.entries(client).reverse()),
    h,
  );
  assert.equal(replay.headers.get("x-served-from-cache"), "true");
  assert.deepEqual(replay.data, original);
  const second = await request("POST", "clients", client, { ...h, "Fineract-Platform-TenantId": "b" });
  assert.equal(second.headers.has("x-served-from-cache"), false);
  assert.equal((await get("/v1/clients?tenantIdentifier=b")).totalFilteredRecords, 1);
  await get("clients", { "Fineract-Platform-TenantId": "other" }, 404);
});
test("manual journal API returns structured validation and reverses through the transaction ID", async (t) => {
  const db = fixture(t),
    { post, get } = await serve(t, db);
  const owner = await post("glaccounts", {
    glCode: "3010",
    name: "Owner capital",
    type: 3,
    manualEntriesAllowed: true,
  });
  const entry = {
    currencyCode: "EUR",
    officeId: 1,
    debits: [{ glAccountId: 1, amount: 15 }],
    credits: [{ glAccountId: owner.resourceId, amount: 15 }],
  };
  const posted = await post("journalentries", entry);
  assert.equal((await get("glaccounts/" + owner.resourceId)).organizationRunningBalance, 15);
  await post("journalentries/" + posted.transactionId + "?command=reverse", { officeId: 1 });
  assert.equal((await get("journalentries?manualEntriesOnly=true&glAccountId=1")).totalFilteredRecords, 2);
  const error = await post(
    "journalentries",
    { ...entry, credits: [{ glAccountId: 1, amount: 12 }] },
    {},
    400,
  );
  assert.equal(error.errors[0].parameterName, "credits");
  assert.equal(balanced(db, "EUR").totalDebits, 30);
});
test("request boundaries, authentication, missing resources and unsupported commands", async (t) => {
  const db = fixture(t),
    { post, get, request } = await serve(t, db, {
      credentials: { username: "demo", password: "local-demo" },
      maxBodyBytes: 150,
    });
  const auth = { Authorization: "Basic " + Buffer.from("demo:local-demo").toString("base64") };
  await get("clients", {}, 401);
  assert.equal((await get("clients", auth)).totalFilteredRecords, 0);
  await post("clients", "{", auth, 400);
  await post("clients", [], auth, 400);
  await post("clients", { fullname: "x".repeat(180) }, auth, 413);
  await post("clients?command=bad", { fullname: "Test" }, auth, 400);
  await get("clients/123", auth, 404);
  await get("clients?offset=-1", auth, 400);
  await get("clients/external-id/%XX", auth, 400);
  await get("not-an-api", auth, 404);
  await request("PATCH", "clients", {}, auth, 405);
  assert.equal(db.clients.list().length, 0);
});

test("templates, lookups, list filters and cancellation of pending applications", async (t) => {
  const db = fixture(t),
    { post, get, request } = await serve(t, db);
  await post("clients", client);
  await post("savingsproducts", depositProduct);
  await post("loanproducts", loanProduct);
  assert.deepEqual((await get("businessdate"))[0].date, [2026, 12, 31]);
  assert.equal((await get("currencies")).selectedCurrencyOptions[0].code, "USD");
  assert.equal((await get("glaccounts?type=2"))[0].id, 3);
  for (const kind of ["loan", "savings"]) {
    const items = kind === "loan" ? "loans" : "savingsaccounts";
    const products = kind + "products";
    assert.ok((await get(products + "/template")).currencyOptions.length > 0);
    assert.equal((await get(products)).length, 1);
    assert.equal((await get(products + "/1")).id, 1);
    assert.equal((await get(items + "/template?clientId=1&productId=1")).clientName, "Sam Sample");
    const { resourceId } = await post(items, { clientId: 1, productId: 1, externalId: "my-acct" });
    const page = await get(items + "?clientId=1&externalId=my-acct&status=100");
    assert.equal(page.totalFilteredRecords, 1);
    assert.equal(page.pageItems[0].id, resourceId);
    assert.equal((await get(items + "/" + resourceId + "/transactions/template")).currency.code, "USD");
    await request("DELETE", items + "/" + resourceId);
    assert.equal((await get(items)).totalFilteredRecords, 0);
  }
});
test("journal account filters preserve links to the originating transactions and reversals", async (t) => {
  const db = fixture(t),
    { get, post } = await serve(t, db);
  await post("clients", client);
  await post("savingsproducts", depositProduct);
  await post("loanproducts", loanProduct);
  for (const kind of ["loans", "savingsaccounts", "savingsaccounts"]) {
    const { resourceId } = await post(kind, { productId: 1, clientId: 1 });
    const path = kind + "/" + resourceId;
    await post(path + "?command=approve");
    await post(path + "?command=" + (kind === "loans" ? "disburse" : "activate"));
  }
  await post("savingsaccounts/1/transactions?command=deposit", { transactionAmount: 250 });
  await post("savingsaccounts/2/transactions?command=deposit", { transactionAmount: 50 });
  const tx = await post("loans/1/transactions?command=repayment", { transactionAmount: 100 });
  await post("loans/1/transactions/" + tx.resourceId + "?command=reverse");
  const detail = await get("journalentries?loanId=1");
  assert.equal(detail.totalFilteredRecords, 8);
  assert.ok(detail.pageItems.every((e) => e.loanId === 1 && e.loanTransactionId));
  assert.equal(detail.pageItems.filter((e) => e.loanTransactionId === tx.resourceId).length, 6);
  const savings = await get("journalentries?savingsId=2");
  assert.equal(savings.totalFilteredRecords, 2);
  assert.ok(
    savings.pageItems.every((e) => e.savingsId === 2 && e.amount === 50 && e.savingTransactionId === 2),
  );
  assert.equal((await get("journalentries?loanId=42")).totalFilteredRecords, 0);
  assert.equal((await get("savingsaccounts/1/transactions")).length, 1);
  assert.equal((await get("accounttransfers")).totalFilteredRecords, 0);
  balanced(db);
});
