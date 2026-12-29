# Pharmacy Web 1.2 • Smart medicine finder

This module runs inside the Express/MySQL sales counter. The Windows SQLite application is separate. No medicines, registrations, substitutes, prescriptions or logins are seeded. All test products and evidence in the automated suite are fictional.

## Start at the counter

1. Choose the branch. Finish or clear the cart before switching branches. Staff accounts are shared across branches. The branch selects inventory and reporting scope.
2. Press F2 and scan a barcode with an Enter suffix, or type a name, manufacturer, SKU, strength, salt or several active ingredients. Combine terms with spaces or a plus sign. Each term must occur in the same product. Narrow the list by form, strength or available stock. The spelling buttons only change the search text.
3. Use the arrow keys to select a result. Tab moves to its quantity. Enter adds that medicine if sufficient units are available. F6 compares the highlighted result. An unavailable exact code, a sole unavailable result or an insufficient quantity opens comparison automatically.
4. Check the pinned request. Change the quantity, pack or sort order. The totals compare the same number of base sale units. A positive price difference means the alternative costs more. Potential savings cannot be negative. PKR calculations use integer paisa before invoice discounts.
5. Verify each eligible lot's warehouse, rack and shelf when picking. The first expiry is shown first. Recent searches and the branch's most sold medicines over 30 days appear after a refresh. Use **Record lost sale** for unmet demand. Avoid patient identifiers in searches, evidence references and notes.

## Set up verified products

Use **Stock** or the existing opening inventory workbook to create SKUs. Enter the actual prescription flag, base unit price and inventory counts. The composition import never changes those counts. Keep one stable selling unit for each SKU. Use a new SKU for a change of inventory basis.

Download [CSV headings](../web/public/medicine-master.csv) from **Medicine master**. Use a UTF-8 CSV or a single-sheet XLSX, up to 5 MB and 5,000 ingredient rows. Preserve leading zeros as text. Map the columns, validate, review every SKU and download the error list if present. Applying a valid file replaces the complete ingredients and specifications of only its listed SKUs in one transaction. Each SKU must list **every** active ingredient. Include one row per ingredient and repeat identical product fields. The server checks duplicate actives, inconsistent rows, product metadata and repeat imports. Never apply a partial update as a complete formula.

| Fields | What to enter |
|---|---|
| sku, manufacturer, form, route, release_type | Exact existing SKU and consistent catalogue vocabulary for the verified manufacturer, dosage form, route and release mechanism. |
| characteristics | Specify all relevant formulation details, including coating, device and delivery characteristics where applicable. A blank or unknown characteristic blocks verification. |
| base_unit | One of tablet, capsule, vial, ampoule, sachet, dose, actuation, patch, suppository, bottle, tube, unit, ml or g. |
| units_per_strip, strips_per_box | Positive whole factors up to 10,000. Leave unused levels blank or zero. A box requires a strip factor. |
| name, salt, aliases | Canonical ingredient and actual salt. Use none only for a verified absence of salt. Separate optional search aliases with a vertical bar. Aliases do not establish identity. |
| strength, unit, denominator, per_unit | Positive decimals with at most 12 integer and 12 fractional digits. Use g, mg, mcg, µg, mL, L, IU, mmol or mEq. Use the base unit for the denominator or a verified concentration per mL, L, mg or g. |
| fill_amount, fill_unit | For concentrations sold by container or dose, supply verified fill in matching mass or volume units. Include the actual amount in each sale unit. |
| policy | Blocked prevents substitution. Review requires independent pharmacist approval. Prescriber requires documented authorization in addition. Either prescription flag also requires that reference. |
| drap, source_ref | Optional authentic DRAP registration and required traceable evidence. No live registry lookup occurs. |

Manager and Admin imports create unverified records. A Pharmacist may verify a reviewed entry or attest to all complete rows in a reviewed file. Product edits and composition replacements invalidate pending approvals. Review the updated data again. A pharmacist must confirm evidence, completeness, restrictions and local dispensing requirements. Software cannot detect an omitted active ingredient in a source that was incorrectly certified complete.

The engine reduces measurements to integer ratios and sorts the full ingredient set. It checks identity, salt, dimension, strength, concentration basis, fill, form, route, release and formulation. An indexed fingerprint locates candidates. The server recomputes each verified specification and compares complete values. No mass-to-activity, salt-to-base or density conversion is inferred. **Matching specifications do not establish therapeutic equivalence.**

## Review and dispense

- Cashier, Manager, Admin and Pharmacist can search and request review. Only Admin manages pharmacist access. IT has no dispensing permission.
- Record a reason for the selected replacement. A different user with the active Pharmacist role opens **Pharmacist reviews** in the same branch, checks evidence, prescription and patient suitability, enters a note and approves or rejects. Record the prescriber authorization reference when required. Unknown prescription status, blocked policy or incompatible sale units prevent substitution.
- The requester reopens reviews and explicitly adds the approved item. No replacement is automatic. The original and substitute cannot share this cart. Approval is tied to both products, their verification and prices, the exact quantity, salesperson and branch. Validity is 30 minutes from request. A changed request needs a new review.
- F3 selects cash, F4 enters exact payment and F5 checks out. The server rechecks role, price, stock, batch eligibility and approval in one locked transaction. A posted substitution records its invoice. Retrying the same payment returns the saved invoice. An unrelated sale entered as an ordinary item cannot identify an undisclosed substitution. Always record the original request in the review workflow.
- This workflow records authorization references. It does not independently authenticate prescriptions or decide whether substitution is legal. Have the responsible pharmacist validate local policies and assign roles before live dispensing.

## Receive and protect inventory

**Stock → Add rack** creates a branch, warehouse, rack and shelf as needed. Choose a receiving location on each vendor bill line. Legacy stock and opening workbook receipts default to Main / Main / Unassigned. Use separate receipt rows when a physical lot spans shelves. Apply a recall to each affected stock row.

**Stock → Batches → Stock controls** sets the location, reserved units, damaged units, quarantine or recall and records the change with a reason. Holds stay on hand. A damage adjustment removes units permanently from on-hand stock, so release the corresponding hold before posting the write-off. Remaining on-hand stock may never be less than the holds.

Only available batches through their Pakistan expiry date contribute on-hand less reserved and damaged units. The counter polls visible results and comparisons every ten seconds. Checkout allocates eligible stock by expiry then batch ID across warehouses in the selected branch. The low threshold comes from the SKU. The near-expiry window includes today through 90 days ahead. Refresh records after catalogue or price changes.

## Reports and operations

**Medicine reports** supports dates, a branch, expandable detail rows, Excel and PDF for all eleven views. Search events include settled queries and item actions. Lost sales require manual entry. Search counts are operational indicators, not unique patient counts. Generic and brand reports use the sale snapshot for new invoices. Older sales without verified historical formulas appear as unverified. Savings are posted pre-discount unit price differences excluding voids. Approvals include decisions without a sale. Expiry filters batch dates. Formula duplication uses the current verified catalogue and branch quantities. Slow movers rank stocked items by period units sold. Suggested purchases cover the greater of the reorder level or 30 days of observed demand, less eligible stock. Review supplier lead times and pack rounding before ordering. Use Excel for non-Latin text if the PDF font lacks glyphs.

The authenticated API extends /api/state and /api/sales. GET /api/finder/compare, /availability, /reviews and /report use the selected branch_id. POST endpoints under /api/finder include events, reviews, decide, locations, controls, master/preview, master/apply and verify. Use the existing same-origin session and CSRF header. See [routes](../web/finder-routes.js) and [browser tests](../web/browser/smart.spec.js) for payloads.

## Safe rollout

Use the [Hostinger guide](HOSTINGER_WEB.md) for Express, Node 22 or 24 and MySQL. For a demo, choose a new free temporary hostname, fresh database, separate setup token and that exact HTTPS origin. Keep existing applications and their environment variables separate. Never import customer backups into a demonstration.

For an upgrade, stop older workers and counter writes, save an independent database export and verify a restore in isolation. [Startup](../web/db.js) creates the additive schema, captures the pre-upgrade business tables of populated versions 1–3 in web_backups, adds the pharmacist role and records version 4. Preserve the original database settings. Reload all clients. Check /health, account access, quantities and invoice totals against the backup. A restore revokes sessions and invalidates unused approvals. For rollback, keep writes paused, use an independently restored database with matching code and reconcile any intervening transactions before reopening.

Use a dedicated MySQL database whose name ends in _test. Set RUN_DB_TESTS=1 and the database environment variables. Run npm ci, npm run build, npm test, npx playwright install chromium and npm run test:browser in order. **The tests clear the disposable test tables.** The browser suite uses the integration test fixtures. The 20,000-item benchmark measures local filtering and the input-to-render interval on a loaded synthetic catalogue. Measure cold loads, network latency, multiple real counters, printer and scanner behavior on the intended site before production use.
