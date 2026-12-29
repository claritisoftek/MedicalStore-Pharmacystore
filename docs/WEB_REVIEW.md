# Pharmacy Web review

The next priority is preventing duplicate vendor bills and payments after an interrupted connection. This review covers the Express and MySQL application at `73a0e3a` and the local changes that follow it. The Windows app uses a separate database and was outside this review.

## Changes verified in Cloud

- **Checkout accuracy.** Clearing a sale retained the previous customer, discount and tender. In Chromium, the next PKR 10 item appeared as PKR 7 with checkout enabled. Clearing the cart or removing the last line now resets those fields. A confirmed sale followed by a failed records refresh shows the sale number and a receipt link. The retry button reloads records without posting the sale again.
- **Counter speed.** [The counter](../web/public/app.js) indexes product codes after each refresh and renders 40 matches at a time. A browser test scanned the last product in a simulated 1,000-item catalogue. F2 focuses search or returns from Sales, F3 selects cash received, F4 fills exact cash and F5 submits a valid checkout.
- **Balances.** [Service.parties](../web/service.js) used to issue one query plus three more per customer or supplier. A single query now aggregates each ledger separately. The integration tests check both types of balances before and after sales, a cancellation and payments.
- **Inventory.** [Stock alerts](../web/public/inventory.js) count medicines with no sellable stock, low stock, upcoming expiry or expired units. The tests cover depleted batches, the expiry day and the inclusive 90-day cutoff. Expired units remain visible and unavailable for sale.

## Recommended next changes

1. **Make purchase and payment retries safe.** In [the transaction service](../web/service.js), `sell` checks a request key, while `purchase`, `payment` and `expense` accept repeated submissions. Give each operation a unique request ID and store the result in the same transaction. Simulate a lost response and retry. Verify one ledger entry and, for a vendor bill, one stock increase.
2. **Reduce data transferred at checkout.** [The state endpoint](../web-server.js) returns every batch for Admin and Manager accounts, including depleted batches. Fetch summary counts with the catalogue and load full batch history when someone opens Batches. Measure response size and checkout time with a year of representative transactions.
3. **Measure contention before adding counters.** [Service.write](../web/service.js) locks the same database row for sales, imports and backups. Time simultaneous checkouts during a large import. Keep the current lock until concurrency tests prove a narrower strategy still prevents overselling, double payments and inconsistent backups.
4. **Add audited stock adjustments.** Record a reason, operator, timestamp and signed quantity for each damaged, expired or recounted batch. Reconcile movements against on-hand quantities and include them in backup and restore tests before allowing production use.

## Verification limits

The test environment used Node 24, MySQL 8.4 and headless Chromium. The synthetic catalogue check covers browser behavior. It provides no production throughput estimate. Before live use, check the physical scanner and receipt printer, rehearse restoration with a copy of the pharmacy database and test concurrent tills on the intended host.
