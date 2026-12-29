# Pharmacy Web review

The Express and MySQL app now protects vendor bills, payments, expenses and stock adjustments from duplicate saves when a response is lost. This review covers the original counter fixes and all four follow-up recommendations. The Windows app uses a separate database and was outside this review.

## Changes verified in Cloud

- **Checkout accuracy.** Clearing a sale retained the previous customer, discount and tender. In Chromium, the next PKR 10 item appeared as PKR 7 with checkout enabled. Clearing the cart or removing the last line now resets those fields. A confirmed sale followed by a failed records refresh shows the sale number and a receipt link. The retry button reloads records without posting the sale again.
- **Counter speed.** [The counter](../web/public/app.js) indexes product codes after each refresh and renders 40 matches at a time. A browser test scanned the last product in a simulated 1,000-item catalogue. F2 focuses search or returns from Sales, F3 selects cash received, F4 fills exact cash and F5 submits a valid checkout.
- **Balances.** [Service.parties](../web/service.js) used to issue one query plus three more per customer or supplier. A single query now aggregates each ledger separately. The integration tests check both types of balances before and after sales, a cancellation and payments.
- **Inventory.** [Stock alerts](../web/public/inventory.js) count medicines with no sellable stock, low stock, upcoming expiry or expired units. The tests cover depleted batches, the expiry day and the inclusive 90-day cutoff. Expired units remain visible and unavailable for sale.

## ERP changes

1. **Transaction retries.** [The transaction service](../web/service.js) saves the request key, operation, user, request fingerprint and result ID in the same transaction as the write. Repeating that request returns its existing ID. The browser freezes the original values for a retry. The tests interrupt a successful response for each form and check the resulting ledger or stock.
2. **Batch details on demand.** [The state endpoint](../web-server.js) returns quantity and expiry summaries with each medicine. Admins and Managers can open Batches for a single product to load its history and costs. Cashiers and IT staff cannot open that endpoint.
3. **Concurrent tills.** Workbook imports group up to 200 rows per database operation while retaining the transaction lock for the whole workbook. A conflict on row 201 rolls back the previous 200 rows. The test for two sales competing for the same remaining units still admits only one sale.
4. **Stock reconciliation.** The Batches view compares on-hand units with received units minus posted sales plus signed adjustments. It shows the reason, operator, time, note and change for every adjustment. The server rejects stale counts, unbalanced batches and inconsistent backups. Adjustments change inventory quantities only. They do not book an accounting expense or change historical vendor bills.

## Local measurement

[The benchmark](../web/benchmark.js) used two fresh MySQL 8.4 databases on the same Cloud computer. Each contained 365 days of synthetic activity, 500 medicines, 365 vendor bills, 3,650 batches and 7,300 sales. Half the batches were depleted. Each trial used the Admin role over loopback and one warm-up followed by 15 sales. The timed checkout includes the sale request and a full records refresh with JSON parsing. It excludes browser rendering and internet latency.

| Measurement | Before at `e5cd208` | With ERP changes |
| --- | ---: | ---: |
| Initial records response, uncompressed | 729,065 bytes | 179,991 bytes |
| Median checkout plus refresh | 96.4 ms | 64.8 ms |
| Slowest of 15 checkouts plus refresh | 123.6 ms | 90.2 ms |
| Work under the import lock, before commit | 6,057 ms | 214 ms |
| Four simultaneous sale requests during import | 6,082–6,138 ms | 245–345 ms |

The contention test started four independent sale requests when the 1,000-row import acquired its lock. It excluded workbook parsing and the follow-up records refresh. The benchmark checked the final sale count and stock. Results vary with the host and workload.

To reproduce, configure a dedicated empty database whose name ends in `_bench_test` and export its database settings. Run `node web/benchmark.js` from the repository root. For the baseline, copy the same script to the `web` directory of a separate checkout at `e5cd208`. Use a different empty database for each run. The script leaves the generated data in place for inspection.

## Verification limits

The test environment used Node 24, MySQL 8.4 and headless Chromium. The synthetic catalogue check covers browser behavior. It provides no production throughput estimate. Before live use, check the physical scanner and receipt printer, rehearse restoration with a copy of the pharmacy database and test concurrent tills on the intended host.
