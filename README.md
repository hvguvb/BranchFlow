# BranchFlow

BranchFlow is a bilingual sales and inventory system for a company with multiple branches. The [Express API](docs/api.md) handles sign-in, branch and employee management, [product pricing](docs/api.md#products-and-skus), [warehouse inventory, alerts and adjustment approvals](docs/api.md#warehouse-stock-and-counts), [cash registers, checkout and invoices](docs/api.md#cash-sales-and-invoices), and sales summaries. See the [requirements](BranchFlow.md), [system design](docs/architecture.md) and [Prisma model](prisma/schema.prisma).

## Explore the sample company

[دليل التجربة بالعربية](docs/demo-ar.md) · [API reference](docs/api.md) · [Database setup](#create-a-local-development-database)

Use Node.js 22.19 and PostgreSQL server tools (`initdb` and `postgres`). On Windows the demo detects the standard PostgreSQL installation folder. For other installations set `PG_BIN` to the server's bin directory. Run these commands from the project root.

```powershell
npm ci
npm --prefix backend ci
npm --prefix frontend ci
npm run demo
```

Open the URL printed in the terminal, usually [the local demo](http://127.0.0.1:5175). Pick a role without entering credentials. Sign out to switch roles. The demo includes three branches, four warehouses, four registers, twelve products and recent sales, returns and customer balances in SYP. Stop with Ctrl+C. Each start builds a fresh disposable database and uses a separate session cookie. Changes never go to the configured PostgreSQL database.

### Customize an invoice

As **Branch Operations Manager**, open **Company settings**. Enter a business name, address, phone number and footer. Preview the color and seller ID setting, then save. Sign out and choose the Aleppo salesperson. Sell a charger (`CHG-20`) and select **Print invoice**. Change the company name again and reopen that invoice to check that its original heading is preserved. Operations can review changes in **Audit log**.

For an existing installation, back up the configured database and run `npm run db:migrate` and `npm run db:generate` before restarting the API. Invoices issued before the settings migration retain their original BranchFlow heading.

### Run the client and API separately

To run the two processes separately, start the API and matching web command in separate terminals from the project root.

| Data | API | Web |
| --- | --- | --- |
| [Configured local database](http://127.0.0.1:5173) | `npm run api:start` | `npm run web:dev` |
| [Disposable demo](http://127.0.0.1:5175) | `npm run api:demo` | `npm run web:demo` |

The configured app requires a real account. Only the disposable API supports the role picker. Keep it on loopback and use fictional data. Register balances and low-stock alerts always show the current snapshot.

Managers can explore six reports and download CSV or PDF files. Only Operations can switch branches and see profit. Warehouse managers can count inventory at their own branch. Sales staff can issue cash invoices and accountants can view approved returns. All accounts have a profile. English and Arabic layout and theme preferences persist locally. The access token stays in memory and the API rotates an HttpOnly cookie on refresh.

### Notifications

Open the bell in the header to see outstanding work grouped by branch. The badge counts open items. Selecting a row opens the relevant page and filters. Completing work removes it on refresh. Counts update when the panel opens, after saved changes, when you return to the tab and every minute while the tab is visible. Finish or clear an active checkout before following a notification.

Try the Aleppo warehouse manager for incoming transfers, purchase deliveries, returns awaiting inspection and low stock. The accountant sees refunds, authorized supplier payments and customers with outstanding balances. A balance is counted once per customer, including opening debt, regardless of how many invoices remain open. It does not imply a missed deadline.

### Monthly expenses and branch performance

Managers can review monthly spending by category on **Overview**. In **Reports → Expenses**, choose a month and category, then export the filtered table to CSV or PDF. The demo has seven payments across three branches totalling 423,500 SYP. Select Aleppo and Transport to see its two payments totalling 24,500 SYP.

Branch managers see only their own branch. Operations can compare branches and see **Profit after recorded expenses** in Overview and the Branch performance report. This equals gross profit less expenses paid from branch registers in the selected period. It covers only recorded cash expenses. It leaves product profit and gross profit unchanged.

### Branches and employees

Sign in as Operations to open **Branches**. Create a branch, edit its name or code, or select **View team**. Archiving preserves history. The API blocks archiving while a branch has active employees, stock, transfers in transit, unresolved returns or pending adjustments. Restore a branch from **Archived**.

In **Employees**, search by name or email and filter by role and account status. Operations can add employees, assign multiple roles, transfer employees, reset passwords and deactivate or reactivate accounts. Changing access, email or password ends that employee’s sessions. Operations cannot change their own roles, branch or active status. Branch managers can only view employees in their assigned branch.

Run `npm run web:build` to check TypeScript and build the client. In production serve `frontend/dist` and forward `/api` and `/health` to the API on the same HTTPS origin. Vite proxies these routes locally to port 4000 or 4001.

For browser tests install Chromium once with `npx playwright install chromium --only-shell` inside `frontend`. Then run `npm run test:web` from the root. The suite starts its own disposable API and client on ports 4189 and 5187 and requires the backend dependencies and PostgreSQL tools.

### Product catalog and warehouses

Sign in as Operations and open **Product catalog**. Start in **Categories** if this is a new installation. **Suppliers** accepts an optional phone number. In **Products**, set a unique SKU, category, sale price and purchase cost in SYP. A product can have up to 100 suppliers. Prices accept Arabic and Western digits and up to two decimal places. Search by name or SKU and filter by category or supplier.

Open **Warehouses** and select a branch to manage its warehouses. Branch managers see only active warehouses at their own branch and cannot access the product catalog or purchasing costs. Creating a warehouse or product does not change stock levels.

Use **Archived** to restore records. Active products must be reassigned before their category can be archived, and suppliers must be unlinked from active products before archiving. Restoring a product lets you replace an archived category and review its active supplier links. Stock and pending operations can block product and warehouse archiving.

### Inventory and stock counts

In **Inventory**, Operations selects a branch and uses **Open stock** once per product and warehouse. **Edit threshold** changes the alert level. Select **Low stock** to find balances at or below that level. Search by name or SKU and filter by warehouse. **Movements** shows signed changes for available and damaged stock separately.

Warehouse and branch managers use **Record count** to report a difference in available units at their own branch. Enter the physical quantity and a reason. In **Stock counts**, a different branch manager at that branch reviews warehouse manager requests, and Operations reviews branch manager requests. Approval applies the difference to the current balance, preserving intervening transactions. Rejection leaves the balance unchanged. Refresh to see changes made by another user.

### Stock transfers

Open **Stock transfers** to see the receiving codes for local warehouses, incoming and outgoing units in transit, and the shipment history. The code combines the branch ID and warehouse ID with a hyphen. Share the intended warehouse's code with the sender. The other branch's stock and employee directory stay private.

1. In the demo, choose **Damascus warehouse** and select **Stock transfers** → **New transfer**. Choose the source before adding products. Pick **Aleppo warehouse · 2-2**, enter whole quantities and review the shipment. Dispatch deducts the items from the source immediately.
2. Sign out and choose **Warehouse Manager** in Aleppo. Open **Stock transfers** and find the incoming reference. The demo also includes `MOVE-101` ready for receipt.
3. Check every item before confirming receipt. The destination gains the units only after confirmation. Leave a mismatched shipment in transit. If the connection drops, retry in the same window with the same reference.

Warehouse managers act only at their assigned branch. Branch managers can monitor local transfers and Operations can switch branches to monitor both sides.

### Purchase orders

Open **Purchases** as the Branch Operations Manager and select the receiving branch. Choose **New purchase order**, a warehouse and a supplier. Add up to 100 different products linked to that supplier. Unit costs start from the product catalog and can be edited for this order in SYP. A new order is an internal record awaiting delivery. It sends nothing to the supplier, changes no stock and posts no payment.

As the Aleppo warehouse manager, open `PO-1001` and compare the delivery against the two ordered quantities before choosing **Receive order**. Only confirm a complete delivery. For a discrepancy, leave it pending and contact Operations. Operations can cancel an open order and enter a corrected one. A full receipt increases available units once and appears in inventory movements. Catalog costs and cash balances stay unchanged.

Branch managers can monitor local orders. Only Operations sees amounts. Search by reference, supplier or warehouse and filter by status. The audit log records creation, receipt and cancellation. The sample Damascus order is `PO-1002`. To enable purchases on a configured database, apply `npm run db:migrate` before restarting the API.

### Supplier accounts and partial payments

Once a warehouse receives an order, its original quantity and unit cost determine the amount owed. In **Supplier accounts**, Operations selects a branch and can filter by supplier, review payment history, authorize a full or partial payment, or cancel an unpaid voucher. Only one authorization can be pending per order. Authorization alone leaves cash and debt unchanged.

The branch accountant sees payment instructions with the supplier, reference and amount. A different employee from the authorizer records the cash payment against an open local register. BranchFlow records the payment internally and does not transfer money externally. Verify the voucher before handing over cash. If a response is lost, retry the same voucher without paying again.

Try Aleppo in the demo. Order `PO-1003` has 580,000 SYP received, 100,000 paid and an 80,000 pending voucher `SP-1002`. Sign in as the accountant and record it to reduce this order's outstanding balance from 480,000 to 400,000 SYP.

Run `npm run db:migrate` before using the configured API. Earlier received orders start with their full amount outstanding if no supplier payments are recorded. Reconcile any amounts settled outside BranchFlow before authorizing payments.

### Customers and credit sales

In the demo, choose the Aleppo accountant, then **Customers**. Invoice `CR-1001` for Samer Ali totals 170,000 SYP. The 20,000 down payment and a 50,000 collection leave 100,000 due. Try a partial collection from an open register, then expand payment history. Only the local accountant can record a collection. Operations and the local accountant can create, edit or disable customers. Disabling a customer prevents new credit invoices while preserving past invoices and collections.

When creating a customer, enter an optional **Opening debt (SYP)** for an existing unpaid balance. If you already created the customer, use **Edit customer** to add it once. Leave this field blank if the debt is already covered by BranchFlow invoices. The original balance stays in the customer record after settlement. Use **Record collection** on the opening debt for a full or partial payment. Only collections affect cash.

In **Checkout**, sales staff or Operations can select **Credit invoice**, choose an active customer and enter a down payment, including zero. Use cash checkout for full payment. A printed invoice shows the original amount owed. The customer account shows the current balance. After a dropped response, retry the same operation without taking money again.

A return reduces the unpaid balance of its own invoice first. The accountant sees the amount to deduct and any cash to refund separately. Even a debt-only return needs an open register for the settlement record. Cash activity includes only actual cash movements.

Run `npm run db:migrate` before starting the configured API. Existing sales remain cash invoices.

### Cash sales and invoices

Open **Sales & invoices**. A branch manager or Operations can use **Registers** to record opening cash once and review each register's current SYP balance. Each demo branch has a register ready to use.

Sales staff can sell at their assigned branch, and Operations can choose any branch. In **Checkout**, choose a warehouse and register, then add products by name or SKU. Only Operations can enter a discount. This amount applies once to the whole line. Review the total, collect the cash, and confirm to post the sale. A price change or insufficient stock blocks the whole basket.

Use **Print invoice** to print or save a PDF from the browser. Managers can browse branch history under **Invoices**. Sales staff can reprint their own invoices by entering the full invoice number. If the connection drops during confirmation, use **Try again** in the same window to reuse the original invoice number. The basket is held in memory. If the window closed, check the invoice number or ask a manager to check the register history before repeating the sale.

### Returns and refunds

Choose **Returns** in the receiving branch. Operations alone has no return actions. The demo role picker covers each step in Aleppo. You can follow one new request by its reference, or try an existing request at any step.

| Demo role | Try this |
| --- | --- |
| Sales Staff | Look up Damascus invoice `DAM-1001`. Pick the Aleppo warehouse, enter quantities, review the estimate and submit. |
| Warehouse Manager | Inspect `RET-1002`. Enter actual quantities including zero and mark received units sellable or damaged. Use separate requests for different conditions of the same item. |
| Branch Manager | Review `RET-1003`. Approve or reject the refund. Only rejection is available for `RET-1007` because no units arrived. |
| Accountant | In **Returns**, open `RET-1004`, select a register and record the cash refund once. Retry a lost response with the same reference without paying again. |

In **Branch accounts**, accountants can review their own branch's invoices and export **Cash activity** for a Damascus calendar day to CSV or PDF. Cash activity reflects payments from this branch's registers, including refunds on sales from other branches. In **Registers**, choose **Count cash** to compare the actual cash against the current balance. Explain any difference before saving. Managers can see the latest count under **Sales & invoices**. Saving a count leaves the register open and preserves its balance.

The original branch's sales decrease when the refund is posted. The receiving branch pays the refund and receives the inspected stock. Estimates reflect the original discount. The server calculates the final amount using actual quantities.

### Expenses and end-of-day closing

In **Branch accounts → Registers**, the branch accountant can use **Add expense** to record a category, receipt description and positive SYP amount. Check **Cash activity** for its reference. The demo includes delivery expense `EXP-1001`. Expenses reduce cash on hand and daily net cash flow. Gross profit on sales is unchanged.

**Close register** compares counted cash with the book balance, requires a reason for a difference and asks for confirmation. Closing stops new sales, refunds, expenses and counts for that register until midnight in Damascus. Refresh to see newly available registers. The balance carries forward without silently writing off a discrepancy. Managers and accountants can choose a day under **Cash activity** to review closed registers, amounts and explanations. The audit log records both expenses and closings.

For an existing development database, run `npm run db:migrate` before restarting the API to apply the cash and reporting migrations. The demo applies it automatically to a disposable database.

### Audit log

Open **Audit log** as a branch manager to see your branch's activity. Operations can review every branch, including archived branches, or choose **Company records** for changes to products, suppliers and categories. Search by an employee's name, record name, invoice or reference. Date filters use Damascus time. Open a row for recorded details, including before and after values when available.

In the demo, sign in as Operations and open the category update from **Data storage** to **Storage**. Search for `MOVE-101` to see the same dispatch recorded at each branch. The Aleppo manager sees only the Aleppo entry. A cross-branch operation can have two entries even though the stock moves once.

## Dashboard and reports

The [dashboard API](docs/api.md#dashboard-and-reports) compares sales across branches, ranks products by net units sold and shows current register balances and low-stock alerts. Each of its five report types supports English and Arabic CSV and PDF downloads. Run `npm --prefix backend install` to install the local PDF renderer. For Arabic PDFs the host needs an Arabic-capable font such as Arial on Windows or DejaVu Sans on Linux.

## Try the backend locally

With Node.js 22.19 and the PostgreSQL server tools installed, run the following in PowerShell. Skip the backend installation if the dependencies are already present.

```powershell
Push-Location backend
npm install
Pop-Location
npm run api:demo
```

The demo prints a temporary password for six sample accounts. Open [the local API](http://127.0.0.1:4001/) to see the service name and status. The demo uses an isolated PostgreSQL database. Try [signing in](docs/api.md#try-the-disposable-demo), [transferring stock from Damascus to Aleppo](docs/api.md#try-a-transfer-in-the-demo), [approving a stock count](docs/api.md#try-a-count-in-the-demo) or [recording a partial return and refund](docs/api.md#try-a-partial-return-in-the-demo). Stop it with Ctrl+C to discard the sample data.

## Start a configured, persistent development database and API

Once the [database](#create-a-local-development-database) and [first manager](docs/api.md#local-setup) are set up, run `npm run api:start` from the project root. Open [the persistent API](http://127.0.0.1:4000/) to check its status. Use the account created during setup. The demo accounts and sample inventory live in a separate database.

For a dedicated local PostgreSQL cluster, setting `BRANCHFLOW_PGDATA` in the root `.env` to its absolute data directory lets both `npm run api:start` and `npm run db:migrate` start PostgreSQL automatically if it is stopped. Set `PG_BIN` to the matching PostgreSQL bin directory if needed. Use `npm run db:start` to run PostgreSQL alone for a pgAdmin session. To stop both, press Ctrl+C in the API terminal and run `npm run db:stop`. The database retains its data.

Leave `BRANCHFLOW_PGDATA` unset for Docker, Windows services and shared servers. Manage those databases separately. Keep the PostgreSQL data directory outside the repository and cloud-synced folders.

## Local backups and recovery

Run the following from the project root with Node 22.19, root dependencies and PostgreSQL client tools installed. Use the same major version of PostgreSQL tools as the server. Set `PG_BIN` if needed. These commands use the configured local `DATABASE_URL` and the public schema. The disposable demo has its own database.

| Command | Effect |
| --- | --- |
| `npm run db:backup` | Save a consistent snapshot with a new ID. Does not stop sales or change the source database. |
| `npm run db:backups` | Show the private folder, IDs, UTC timestamps and file sizes, newest first. |
| `npm run db:verify` | Check the newest archive's size, SHA-256 checksum and PostgreSQL table of contents offline. |
| `npm run db:restore -- latest` | Verify the latest archive, create a new database and compare restored row counts with the original snapshot. |
| `npm run test:backup` | Exercise a complete restore on a temporary password-protected loopback cluster. |

For a specific backup, replace `latest` with its ID or run `npm run db:verify -- BACKUP_ID`. On Windows, open `%LOCALAPPDATA%\BranchFlow\backups` in Explorer. On other platforms the default is `~/.local/share/BranchFlow/backups`. Override it with an absolute `BRANCHFLOW_BACKUP_DIR` outside the project and PostgreSQL data directory.

Keep both files with the same ID together. The `.dump` contains private business records and employee password hashes. The `.json` stores the checksum and table counts. These files are unencrypted. Restrict access to the folder and keep a separate protected copy on another device. A checksum detects accidental changes. Only restore a pair from a trusted source. Database roles, server configuration and application secrets must be managed separately. Session rows are excluded so employees sign in again after recovery.

### Recover without overwriting the current database

1. Choose a known good backup and run the restore command. The configured local role needs access to the `postgres` maintenance database and permission to create databases.
2. Wait for **Restore verified**. Inspect the new `bf_restore_...` database in pgAdmin. Check sample invoices, balances and inventory. An unsuccessful restore can leave an empty or unverified database. Keep the app on its original connection if verification fails.
3. To switch deliberately, pause writes and stop the API. Preserve the original connection settings. Change only the database name at the end of `DATABASE_URL` in the root `.env` to the verified name. Apply `npm run db:migrate` if the backup predates the current migrations, then run `npm run api:start` and sign in again. Changes made after the snapshot are absent from the restored database. Reconcile those before resuming work.
4. To switch back, stop the API, restore the previous database name and restart the API. No backup or restore command changes `.env` or deletes an existing database.

## Run the database checks

Both checks require Node.js and the PostgreSQL server tools. Each creates its own disposable cluster, applies the migrations and removes the cluster afterward. Neither uses Docker or `DATABASE_URL`. The [SQL scenarios](tests/constraints.sql) run without npm packages. The HTTP tests also require the backend dependencies installed above.

On Windows the tests detect PostgreSQL under Program Files. Set `PG_BIN` to select a different installation.

```powershell
# Optional override
# $env:PG_BIN = 'C:\Program Files\PostgreSQL\19\bin'
npm run test:db
npm run test:api
```

The test covers a Damascus sale returned in Aleppo, the 3,500 SYP profit example, and rejected writes such as a second refund or an adjustment approved by its requester.

## Create a local development database

Use an empty database dedicated to BranchFlow. This setup uses Node.js 22.19, npm and Docker Compose. From the project root, copy the example once.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Set a unique password in both places in `.env`. Encode URL special characters in the connection string. Docker binds PostgreSQL to localhost on port 5433 to leave port 5432 available for other projects.

```powershell
docker compose up -d --wait db
npm install
npm run db:validate
npm run db:migrate
npm run db:generate
```

For an existing local PostgreSQL installation, create an empty `branchflow` database, set `DATABASE_URL` to its actual credentials and port, and skip the Docker command. Keep the SQL migrations as the deployment history. They include checks and a reporting view beyond the Prisma model.

## Explore in pgAdmin

For Docker, register a server with host `127.0.0.1`, port `5433`, database and username `branchflow`, and the password from `.env`. In Query Tool, inspect the tables and the reporting view.

```sql
SELECT table_name, table_type
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_type, table_name;
```

The development database starts empty. Follow [the API setup](docs/api.md#local-setup) to create the first manager. Test fixtures live only in disposable clusters. To stop the Docker service and retain its data, run `docker compose down`.
