# Supported workflows

[Project overview](README.md) · [Quick start](README.md#quick-start) · [CLI](README.md#command-line) · [Guide](GUIDE.md)

Version 0.1 follows the resource names, status IDs and command conventions in the [Apache Fineract reference source](https://github.com/apache/fineract/tree/560656fea0175885dae84856ce5f2ad9aae3c176). Use the tables below to find the resources and commands available in this independent implementation.

## HTTP API

Use `/fineract-provider/api/v1` as the base path. Short aliases are `/api/v1` and `/v1`. Send JSON objects for writes. The server returns JSON, including Fineract-style validation errors.

| Resource | Operations |
| --- | --- |
| `clients` | POST create, GET list, GET template, GET by ID, PUT details, DELETE pending |
| `clients/{id}` | POST with `command=activate` or `command=close` |
| `clients/{id}/accounts` | GET loan and savings summaries |
| `savingsproducts`, `loanproducts` | POST create, GET list, detail and template |
| `savingsaccounts`, `loans` | POST apply, GET list, detail and template, DELETE pending |
| `savingsaccounts/{id}` | POST approve, undoapproval, reject, withdrawnByApplicant, activate, calculateInterest, postInterest, close |
| `savingsaccounts/{id}/transactions` | POST deposit or withdrawal, GET list, detail and template |
| `savingsaccounts/{id}/transactions/{transactionId}` | POST undo or reverse the latest eligible transaction |
| `loans?command=calculateLoanSchedule` | POST a repayment schedule preview before applying |
| `loans/{id}` | POST approve, undoapproval, reject, withdrawnByClient, disburse, undoDisbursal |
| `loans/{id}/transactions` | POST repayment, GET page, detail and template |
| `loans/{id}/transactions/{transactionId}` | POST a replacement amount or use zero to reverse the latest repayment |
| `accounttransfers` | POST savings to savings or loan, GET list and detail |
| `glaccounts` | POST detail account, GET list and balances |
| `journalentries` | POST balanced journal, GET paged entries and individual lines |
| `journalentries/{transactionId}?command=reverse` | POST a reversal of a manual journal |
| `trialbalance?currencyCode=USD` | GET local trial balance, optionally with `asOf=YYYY-MM-DD` |
| `offices`, `currencies`, `businessdate` | GET local reference data |

Use POST commands as query parameters, for example `POST /loans/1?command=approve` with `{"approvedOnDate":"2026-01-10"}`. The single office has ID 1. Pass `external-id/{externalId}` in place of a numeric client, savings, loan or transaction ID. The account must own the requested transaction. Filter journal entries by `loanId`, `savingsId`, `glAccountId` or `transactionId` to reconcile individual accounts.

For account details use `associations=transactions`, `associations=repaymentSchedule` or `associations=all`. Use `fields=id,accountNo` to select top-level response fields. Collections with `pageItems` support `offset` and `limit`. Loan transaction pages use `page` and `size` with a `content` array.

## Calculation rules

| Topic | Behavior |
| --- | --- |
| Money | Pass decimal strings or numbers. Amounts use integer minor units with up to six decimal places and 15 significant minor-unit digits. Each currency keeps one precision per tenant. |
| Rounding | Rates have up to six fractional digits. Proportions use integer ratios and ties-to-even rounding at the currency boundary. The last installment settles the principal residual. |
| Dates | ISO dates, English month names, numeric day-first dates and date arrays are accepted. Month-first numeric input uses an explicit `MM/dd/yyyy` format. Date responses use year, month and day arrays. |
| Savings | Daily closing balances accrue simple annual interest on a 360, 365 or 366 day basis. Explicit posting includes the posting date. Posted interest participates from the following day. |
| Loan terms | Individual loans use one disbursement, fixed installments, and flat or declining interest. The schedule supports equal principal or equal installments. Each period has a full periodic rate, including a custom first due date. |
| Embedded export | `bank.loans.repaymentRows(id)` and `bank.loans.repaymentRows(ids)` read a consistent snapshot of scheduled and paid amounts in integer minor units with ISO dates and currency precision. See [Export repayment rows](GUIDE.md#export-repayment-rows). |
| Allocation | Repayments settle the oldest installment first, interest before principal. An early payment follows the original schedule. The final payment closes the loan. |
| Reversal | Reverse eligible postings in reverse chronological order. Each reversal retains the original and posts opposite ledger lines. A corrected repayment is one atomic reversal and replacement. |
| Transfers | Savings is type 2 and a loan is type 1. Both legs require the same currency and accounting rule. The transfer and its journals commit together once both legs succeed. |

The loan input codes are `interestType` 0 for declining and 1 for flat, `amortizationType` 0 for equal principal and 1 for equal installments. For `repaymentFrequencyType` and `interestRateFrequencyType`, 0 means days, 1 weeks, 2 months and 3 years. For a 12% annual rate with monthly repayments, use `interestRatePerPeriod: 12`, `interestRateFrequencyType: 3` and `repaymentFrequencyType: 2`.

## Accounting

Products default to cash accounting (rule 2). Rule 1 keeps the account history only. Default GL IDs are 1 cash, 2 loan portfolio, 3 savings control, 4 interest income, 5 interest expense and 6 transfer clearing. Configure product GL mappings during creation. Each currency has a separate trial balance.

| Posting | Debit | Credit |
| --- | --- | --- |
| Cash deposit | Cash | Savings control |
| Cash withdrawal | Savings control | Cash |
| Savings interest | Interest expense | Savings control |
| Loan disbursement | Loan portfolio | Cash |
| Loan repayment | Cash | Portfolio principal and interest income |
| Transfer | Sender control, then clearing | Clearing, then recipient control or loan principal and income |

Version 0.1 focuses on local, single-office simulations with explicit posting dates, sufficient funds and fixed schedules. Full upstream coverage, regulated production operation, scheduled processing, fees and penalties, overdrafts, accrual accounting and advanced loan restructuring remain separate work.
