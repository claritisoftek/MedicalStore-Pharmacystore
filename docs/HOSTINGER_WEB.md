# Pharmacy Web 1.2

Read the [medicine finder and migration guide](SMART_MEDICINE_FINDER.md) for the counter, verification, pharmacist reviews, inventory controls and reports. The [1.1 release notes](PRODUCTION_1_1.md) describe earlier changes.

# Pharmacy Web — Hostinger deployment and operation

## What changed
The repository now includes an independent browser application in addition to the existing Python/Tk Windows application. The root `package.json` identifies **Express** to Hostinger, installs pinned dependencies using `package-lock.json`, and starts `server.js`. The web UI uses the selected Warm Dispensary palette and existing licensed/generated application assets. The desktop source, installer workflow and SQLite files are not replaced.

Web technology: Node.js 22 or 24, Express 5, MySQL/MariaDB InnoDB through mysql2, browser HTML/CSS/JavaScript, ExcelJS for .xlsx and Sharp for safe logo normalization. No Python or build-time database connection is needed for the web build. `npm run build` validates JavaScript; this is a running Express backend, not a static export.

## Deploy from your GitHub repository
1. In Hostinger choose **Node.js Web App**, reconnect this repository, branch **main**, root directory **/**, framework **Express**, Node **22** (or 24).
2. Install command: `npm ci`. Build command: `npm run build`. Start command: `npm start`. Entry file if requested: `server.js`. Do not select static hosting or point the application root to `web/public`: that would omit authentication and the database API.
3. Create a **new dedicated empty MySQL database and database user** in hPanel → Databases → Management. Do not select another customer's or an existing application's database. Copy the full names including Hostinger's account prefix.
4. Add the following environment variables in the Node.js application settings. Keep real passwords and tokens outside GitHub:

| Name | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `APP_URL` | Your exact HTTPS website origin, e.g. `https://pharmacy.example.com` (no path) |
| `DB_HOST` | `127.0.0.1` for Hostinger's local MySQL service |
| `DB_PORT` | `3306` |
| `DB_SERVER_PUBLIC_KEY_PATH` | For local MySQL 8 with caching_sha2_password, set the absolute path to the server’s public_key.pem supplied by the database administrator. Refresh it on key rotation. This authenticates the password exchange only. Use a private local database connection. |
| `DB_USER` | Full database username from hPanel |
| `DB_PASSWORD` | That database user's password |
| `DB_NAME` | Full dedicated database name from hPanel |
| `SETUP_TOKEN` | A private random value of at least 32 characters; use a password manager to generate it |
| `TZ` | `Asia/Karachi` |

Hostinger provides `PORT`; the server uses it. `.env.example` is documentation only. Never upload a real `.env` to GitHub. `APP_URL` must exactly match the origin used in your browser; a wrong domain or HTTP/HTTPS mismatch blocks form submissions intentionally. Keep HTTPS enabled.

5. Deploy/restart. Startup creates the web tables without inserting business records. `/health` returns `{ "ok": true }` only when MySQL is reachable. The build can succeed even if database variables are missing; check **runtime logs** for connection errors.
6. Visit your site. Create the first Admin with your private `SETUP_TOKEN`, username and a password of at least 10 characters. There is no default administrator/password. Once configured, the public setup endpoint cannot create another first Admin.
7. Confirm login, an empty catalogue, company profile save and a backup download. On a disposable test database, test purchase → sale → receipt before entering real records. Document the deployed URL and source commit for the customer.

This change prepares the repository for hosting. It does not create a Hostinger website/database, configure DNS, or enter credentials in your account automatically.

Official Hostinger references:
- https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/
- https://www.hostinger.com/support/connecting-a-hostinger-mysql-database-to-a-node-js-application/
- https://www.hostinger.com/support/how-to-add-environment-variables-during-node-js-application-deployment/

## Daily operation
- **Stock** shows four counts that filter the medicine list. Counts overlap. A medicine with no sellable units also counts as low stock. The expiry column shows the next sellable expiry and the number of units expiring within 90 days or already expired. Use the same whole unit for purchase and sale prices.
- **Suppliers and Purchases** let you create a supplier and add dated batches to a vendor bill. Enter the amount paid, save the bill and print it on A4. Saving updates inventory and payables together.
- **Counter** accepts formula, salt, strength, manufacturer, medicine name, SKU and barcode searches. F6 opens comparison. Press Enter to add an item. Edit quantities, choose a customer for credit, then enter any discount and cash received. Checkout uses current server prices and the earliest unexpired batches. The system records the applied payment and displays excess cash as change. F2 returns to search from Counter or Sales. F3 selects cash received. F4 fills exact cash. F5 submits a valid checkout. Clearing the cart or removing the last item resets the customer, discount and cash.
- **Customers and Suppliers** show balances and printable statements. Admins and Managers can record payments up to the outstanding amount. Cashiers can add customers and sell.
- **Sales** lists the latest 200 records and offers receipt reprints. Cashiers see their own sales. Admins and Managers can cancel a whole sale on the same day if subsequent payments allow it. Partial and historical returns are unavailable.
- **Expenses / Reports:** record expenses and run date-range revenue, cost of goods, operating-result and cash-movement reports. Figures use PKR paisa integers; Pakistan calendar dates are used server-side.
- **Administration** lets authorized users update the company profile, manage accounts, download backups and review recent activity. Only Admins can manage other Admins or restore backups. Changing one's password signs out all of that user's sessions. Sessions expire after eight hours and persist in MySQL across server restarts.

## Safe retries and stock corrections

If a vendor bill, payment, expense or adjustment shows **Save not confirmed**, keep the dialog open and choose **Retry same save**. The browser resends the frozen values with the original request key. Closing the dialog, reloading the page or starting a new form loses that pending request. Check the affected records before re-entering a transaction.

Admins and Managers can open **Stock → Batches → Adjust**. Choose Damage or Expiry and enter the number removed. Expiry is available after the expiry date. For a recount, enter the physical count, including zero if the shelf is empty. Review the new quantity and signed change, enter an explanatory note and choose **Record adjustment**. If someone changed stock while the dialog was open, reopen Batches and count again.

Batches shows the original quantity, posted sales, net adjustments and remaining units. Cancelled sales do not reduce stock. If the calculated quantity differs from on-hand units, adjustments are blocked pending review. Corrections remain in batch history and backups. An adjustment does not revise the purchase amount or book a financial write-off.

## Printer behavior
Receipts support 58 mm, 80 mm and A4 browser layouts. Vendor bills, statements and reports use A4. Use **Print / Save PDF** and choose the matching paper size in the browser and installed printer driver. Browser security requires the user's print dialog; silent Windows native printing is a desktop-only feature. No remote host can directly control a customer's USB printer. Actual thermal roll margins/height, A4 output and barcode scanner hardware require device acceptance checks.

## Excel opening inventory
Use the web template with these columns in order. Keep the header row as `sku, name, barcode, category, price, reorder, batch, expiry, quantity, cost, brand, prescription, variant`. Enter the brand and a Yes or No prescription flag. The variant may be blank. Use up to two decimal places for PKR prices and costs, `YYYY-MM-DD` for dates and whole numbers for quantities and reorder levels. Upload `.xlsx` up to 5 MB / 5,000 data rows, validate/preview, then explicitly Apply. Formula cells and expired stock are rejected. Identical workbook bytes cannot be applied twice. Importing changed files again can add new batches, so operators must check contents carefully. Existing SKUs must match catalogue fields. Imports do not load transaction history or opening party balances.

## Backups, restore and redeployment
Business data, logos, sessions and audit records are in MySQL, outside the source checkout. Keep the same database variables during redeployment; never drop/reset the production database to update code.

Admin downloads a versioned **web JSON backup**, including account password hashes and all business tables. Store it securely off-host. Browser restore currently accepts files up to 12 MB; for larger databases use managed MySQL backups/exports and a developer-supervised restore. Do not expose backup files in public folders. Use a valid backup and the current Admin password to restore; the operation validates schema columns, account hashes, batch quantities, invoice arithmetic and database relationships and applies in a single transaction. It records a safety snapshot in `web_backups` before replacing data. If restore fails, current records remain. Successful restore signs out everyone; sign in with accounts from the backup. Administration lists safety snapshots for download. Safety snapshots are in the same MySQL database, so also maintain independent Hostinger/off-host database backups.

The Windows SQLite database and web MySQL database are **separate**. They do not synchronize automatically, and their backups are not interchangeable. Opening stock can be transferred through the documented web Excel template; transaction-history migration requires a separate validated migration.

## Security and maintenance
- No registration for additional users; only Admin creates users. First setup is guarded by a private hosting token.
- Passwords use salted PBKDF2-SHA256 (600,000 rounds), compatible in algorithm with the desktop but separate accounts/storage.
- Random session tokens are stored as SHA-256 digests in MySQL. HttpOnly, SameSite=Strict and production Secure cookies; CSRF token + exact-origin validation on changes; sign-in rate limiting; Helmet CSP and security headers.
- Server enforces roles; hiding UI controls alone does not grant/restrict access. No SQL credentials or password hashes are returned by normal state endpoints.
- All mutations take a shared InnoDB transaction lock; stock checks, FEFO allocation and ledger updates are atomic across processes. Checkout keys make identical retried submissions return the same invoice, protecting against a lost response/double click. The browser freezes an uncertain checkout for retry; stale displayed prices are rejected until the operator refreshes and reviews the cart.
- Browser templates escape business text. Logos are size/pixel-limited, decoded, resized and re-encoded as PNG; external logo URLs/SVG uploads are not accepted.
- Run one application instance for in-memory login rate-limit consistency; sessions and accounting transactions themselves are database-backed. Add a shared rate-limit store before scaling to multiple independent instances.
- Keep pinned dependencies and lockfile; run `npm ci`, `npm run build`, `npm test`, `npm audit`. Run full tests with a dedicated MySQL database name ending `_test` and `RUN_DB_TESTS=1`. Tests erase that test database's application tables, never run against production.
- Version 4 adds the medicine finder tables, pharmacist role, sale snapshots and branch stock controls. Populated databases on versions 1–3 receive a safety snapshot. See the [upgrade procedure](SMART_MEDICINE_FINDER.md#safe-rollout).
- Schema version 3 adds `stock_adjustments` and `operation_requests`. On startup, populated v1 and v2 databases receive a safety snapshot before the version update. Make an independent backup before upgrading, stop older workers and reload all browser tabs after deployment. Old clients without request keys cannot post bills, payments or expenses. Version 3 restores accept v1 and v2 backups with empty adjustment and retry histories. Do not run an older app against a v3 database.
- `web/service.js`: business transaction logic. `web/db.js`: schema and connection boundary. `server.js`: authentication, routes and deployment entry. `web/public/`: responsive UI/print controls. `web/printing.js`: escaped documents. `web/test/`: Node tests. `web/browser/`: browser acceptance checks. `.github/workflows/test-web.yml`: MySQL integration and browser CI.

## Scope and acceptance limits
Hosted app requires internet; offline Windows operation remains available in the desktop release. Multi-user browser access shares one pharmacy database (not separate tenants). There is no offline sync, tax/FBR integration, prescription register, partial returns or purchase amendments. Prices are generic PKR amounts. List views show the latest 200 sales, vendor bills and expenses, latest 100 audit events; date-range reports include all matching database records. Physical printers, production Hostinger runtime, clean Windows devices and customer acceptance must be verified after deployment; a GitHub CI result does not claim those checks.

## API map for later changes

Send a fresh UUID in `request_key` for each new purchase, payment, expense or adjustment. Retry the same operation with the original key and identical JSON values. Successful writes return the record ID. Reusing a key with a different user, operation or payload fails.

`POST /api/adjustments` accepts `batch_id`, `expected_quantity`, signed integer `delta`, `reason` (Damage, Expiry or Recount), `note` and `request_key`. For a recount, the browser converts the physical count into the signed difference. The server checks it against the current batch.


All mutation routes accept JSON; after login they also require the session cookie, exact `APP_URL` Origin and `X-CSRF-Token`. Money sent to the API is a PKR decimal string; stored/returned monetary values are integer paisa. Browser requests use `web/public/app.js`'s `api()` helper. No arbitrary SQL/query endpoint is exposed.

| Routes | Access / purpose |
| --- | --- |
| `GET /health`, `GET /api/status` | Public runtime readiness / initial setup status |
| `POST /api/setup`, `POST /api/login` | Setup token / credentials; rate limited |
| `GET /api/me`, `POST /api/logout`, `POST /api/password` | Current account and session lifecycle |
| `GET /api/state` | Role-filtered UI data; no password hashes or session tokens |
| `POST /api/sales` | Both roles; lines, customer, discount, tender, checkout request key and displayed subtotal |
| `POST /api/parties` | Both roles for customers; Admin for suppliers |
| `POST /api/products`, `/api/purchases`, `/api/payments`, `/api/expenses` | Admin and Manager business operations |
| `GET /api/products/:id/batches`, `POST /api/adjustments` | Admin and Manager batch reconciliation and adjustments |
| `POST /api/sales/:id/void` | Admin; complete same-day cancellation only |
| `GET /api/report`, `/api/statement/:id` | Admin financial reporting |
| `POST /api/profile`, `/api/users` | Admin branding / account creation |
| `GET /api/import/template`, `POST /api/import/preview`, `/api/import/apply` | Admin opening-stock workbook flow |
| `GET /api/backup`, `/api/backup/safety/:id`, `POST /api/restore` | Admin backup/restore; restore rechecks current password |
| `GET /print/sale/:id`, `/print/purchase/:id`, `/print/statement/:id`, `/print/report/0` | Authenticated escaped documents; Cashier restricted to own sales |

Automated tests use disposable records and are never run against the live customer's database. A source update should pass the web workflow before merging to main. The Windows workflow separately verifies the existing desktop deliverable.


## Hostinger LiteSpeed startup compatibility (2026-10-24)

Hostinger runtime logs confirmed `ERR_REQUIRE_ASYNC_MODULE`: its LiteSpeed launcher requires the entry file rather than executing the npm start command. `server.js` is now a minimal dynamic-import entry, with no top-level await or direct-execution guard. It starts `web-server.js` asynchronously under either launcher. The application factory remains importable without opening a listener for tests. Startup loads an optional root `.env` file without replacing platform environment variables. Keep the Hostinger entry file set to `server.js`. A successful syntax build alone does not verify startup; check runtime logs and `/health` after deployment.
