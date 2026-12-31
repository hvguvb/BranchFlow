# BranchFlow architecture

## Application boundaries

Use one Express application with domain modules and one PostgreSQL database. A refund can then update a register, inventory and the original branch's sales in one transaction. Each module owns its writes. The browser only communicates with the API.

| Layer | Planned responsibilities |
| --- | --- |
| React, TypeScript, Vite | English and Arabic views with i18next, RTL layout, Tailwind CSS, shadcn/ui and Recharts |
| Express, TypeScript, Zod | Validate inputs, resolve the active employee, check permissions and return only permitted fields |
| Identity | Issue short-lived JWT access tokens, rotate refresh tokens, store their hashes in Session and revoke sessions on logout |
| Prisma and PostgreSQL | Run transactions, enforce relational constraints and preserve historical amounts in SYP |
| Vitest and Supertest | Test authorization, API results and concurrent requests alongside the SQL checks |

## Data model

The [Prisma schema](../prisma/schema.prisma) defines 21 tables. The diagrams focus on the two paths that cross branch boundaries.

### Sales and returns

```mermaid
erDiagram
    Branch ||--o{ Sale : sells
    Sale ||--|{ SaleLine : includes
    Sale ||--o{ ReturnRequest : references
    Branch ||--o{ ReturnRequest : receives
    ReturnRequest ||--|{ ReturnLine : includes
    SaleLine ||--o{ ReturnLine : identifies
    ReturnRequest ||--o| Refund : settles
    Register ||--o{ Refund : pays
```

A sale is a completed invoice. The [checkout migration](../prisma/migrations/202612280001_sales/migration.sql) stores SKU, product name, unit price, unit cost and total discount per line. Earlier invoices receive the product labels available when the migration runs. PostgreSQL computes SYP totals as decimals and returns strings. A return line references both its request and original invoice line using the same sale ID.

Checkout locks the active seller, checks permissions, then serializes retries on the invoice number. It compares the branch, seller, warehouse, register and sorted lines with any existing sale before inspecting stock. Each new checkout locks products and balances in product ID order. The invoice, movements, available quantities and audit event commit together. Register balances include opening cash, cash sales, down payments and collections, less actual cash refunds, expenses and paid supplier vouchers. Receipts and their audit records exclude costs and profit.

### Stock and inventory movements

```mermaid
erDiagram
    Branch ||--o{ Warehouse : owns
    Warehouse ||--o{ Stock : holds
    Product ||--o{ Stock : identifies
    Stock ||--o{ StockMovement : records
    Stock ||--o{ Adjustment : counts
    Adjustment ||--o| StockMovement : posts
    Transfer ||--|{ TransferLine : includes
    TransferLine ||--o{ StockMovement : moves
```

Each warehouse has one stock row per stocked product. Available and damaged quantities are separate. A low-stock query compares available units with the warehouse's threshold. The two warehouse references on a transfer identify its sending and receiving branches.

| Module | Tables |
| --- | --- |
| Organization and access | Branch, Employee, EmployeeRole, Session, Warehouse, Register |
| Catalog | Product, Category, Supplier, ProductSupplier |
| Inventory | Stock, StockMovement, Adjustment, Transfer, TransferLine |
| Checkout and returns | Customer, Sale, SaleLine, Collection, ReturnRequest, ReturnLine, Refund |
| Audit | AuditEvent |

## Enforcement boundaries

PostgreSQL checks branch ownership of registers and warehouses on transactions, invoice consistency on returns, nonnegative balances in Stock, discount bounds, independent adjustment review and one refund per request. Unique movement keys prevent a second posting for the same source line and step. See [the initial migration](../prisma/migrations/202612270001_initial/migration.sql).

The [employee and manager API](api.md) implements sign-in, session rotation, branch checks, branch and staff management, and financial visibility on the current read endpoints. The [management migration](../prisma/migrations/202612270003_management/migration.sql) rechecks the operations role under lock, records changes with their audit events, and revokes sessions when account access changes. Branch archiving and employee deactivation preserve existing foreign keys. The following rules also apply as transaction, audit and export endpoints are added.

- Resolve roles and home branch from the active employee. Require an explicit action permission as well as a branch match. Only the operations manager has global branch scope. Unspecified actions remain denied.
- Limit invoice lookup for a cross-branch return to the exact reference and necessary fields. Use separate branch-scoped audit entries for the selling and receiving branches, linked by the return ID. Exclude costs from general audit details.
- Use explicit field selections for every list, total, detail and export. Only the operations manager may grant discounts or query costs, profit and margins. Both export formats must use the same authorized report query.
- Keep transaction records immutable after completion. Update stock, insert its movement and write the audit event together. A failed operation rolls back all three. No automatic stock changes occur from inserting a movement alone.

### Inventory administration

The [inventory migration](../prisma/migrations/202612270004_inventory_setup/migration.sql) keeps each warehouse in one branch. Categories, suppliers and products belong to the company. Their audit events use a null branch ID, and the database requires a branch ID for other entities. Branch-scoped audit queries must exclude company-wide events.

The [product and stock migration](../prisma/migrations/202612270005_products_stock/migration.sql) rechecks roles under lock and records changes and audit entries together. Product edits validate active category and supplier links. SKU uniqueness ignores case and surrounding spaces. Stock setup locks the active branch, warehouse and product. A positive opening balance creates a movement, while a zero opening only creates the stock row and audit entry.

Stock counts lock the balance before reading the recorded quantity and checking for a pending request. Review locks the request, verifies the reviewer against the saved requester role, and locks the current stock row before applying the difference. The movement has a unique adjustment ID. Alerts use the current sellable quantity and exclude damaged units.

## Transaction rules

| Action | Server operation in one transaction |
| --- | --- |
| Sale | Lock affected stock rows in stable key order, verify availability, create the invoice and its lines, decrement available stock and record the sale movements. |
| Transfer | On dispatch, debit only the source and record IN_TRANSIT. On receipt, require the destination branch and update only an IN_TRANSIT transfer. Credit destination stock once. |
| Adjustment | Preserve the requester's role. For a warehouse manager require the local branch manager. For a branch manager require the operations manager. On approval apply counted minus recorded to current stock, preserving intervening movements. Rejection changes no stock. |
| Return | Require local sales staff, then warehouse inspection, then branch manager review. Lock the original sale lines and check remaining quantities across all branches, including outstanding reservations. Release reservations on rejection. |
| Refund | Require the receiving branch's accountant and an approved request. Verify inspected quantities, calculate the refundable share of the discounted price and cap cumulative refunds at the amount paid. Record payment, stock by condition, movements and REFUNDED together. |

Use the invoice number, transfer reference, return reference or payment reference to identify retries. On a repeated request, verify the original payload and authorization before returning the existing result. A conflicting payload must fail.

### Stock in transit

The [transfer migration](../prisma/migrations/202612280003_transfers/migration.sql) checks the employee's local warehouse role under lock. Dispatch serializes retries by reference and locks active branches, warehouses, products and source balances in a stable order. The checkout and transfer paths use the same stock rows and product order. A transfer line retains the SKU and name at dispatch. Existing lines receive the catalog labels available when the migration runs.

In-transit totals derive from open transfer lines. Confirmation locks the transfer at the destination, credits the saved quantities and marks the shipment received in one transaction. A new destination balance starts with zero damaged units and a zero alert threshold. Existing thresholds and damaged units are preserved. Each transfer line links to one dispatch and one receipt movement. Each step writes an audit entry for each branch.

### Purchase orders

The [purchase migration](../prisma/migrations/202612300003_purchases/migration.sql) stores the supplier name, SKUs, product names, quantities and exact SYP unit costs at order time. Only Operations receives costs and totals. Audit snapshots exclude both. The reference serializes retries. Stock and movement writes use the locked order and a unique purchase line link. Archiving an open order's warehouse or branch is blocked until cancellation or receipt. Receiving stock does not revalue existing inventory, update the catalog, or debit a register.

### Supplier payments

The [customer credit migration](../prisma/migrations/202612310001_customer_credit/migration.sql) derives the receivable for each credit invoice from its discounted lines, less the down payment, subsequent collections and completed return offsets. Collections and refunds lock the same original sale. A refund in another branch offsets the original invoice while only the cash remainder leaves the receiving register. The CustomerCash view feeds both register balances and cash activity. A collection never creates a second sale. An outstanding receivable prevents branch archival.

The [supplier payments migration](../prisma/migrations/202612300004_supplier_payments/migration.sql) derives PurchaseBalance from received lines and paid vouchers separately. It locks the purchase before changing a voucher and serializes paid movements with register closing. A unique partial index enforces a single active voucher per order. A completed payment updates the derived register balance and the cash report. It leaves purchase line costs, inventory, gross profit and operating expenses unchanged. Unpaid supplier debt blocks branch archiving.

### Return reservations and settlement

The [returns migration](../prisma/migrations/202612280002_returns/migration.sql) locks the original sale lines in ID order for requests, inspections and rejections. `ReturnCapacity` subtracts both active reservations and completed returns across all branches. Each new reservation receives its proportional share of the remaining amount after discounts, rounded to the nearest hundredth of a Syrian pound with ties rounded up. A partial inspection prorates the reservation, releasing the unused quantity and money. Returning the last unit consumes the exact remainder.

The accountant records an already authorized cash payment. The API does not send money through an external provider. The database locks the request, enforces unique payment references and posts inventory in product order. The receiving warehouse gets a stock row if necessary. Only positive received quantities create movements. A posting failure rolls back payment, movements and stock. Both branches receive a linked audit entry for each step, or one entry for a same-branch return. Costs, profit and payment references stay out of those entries.

## Reporting example

For the initial cash-register model, a sale credits its own register and a refund debits the receiving register. The selling branch owns both revenue and cost reversals. The [ProfitEvent view](../prisma/migrations/202612270002_profit/migration.sql) uses sale time for sales and payment time for completed refunds. Pending and rejected requests contribute nothing. A return in a later period affects that period.

The following internal query illustrates gross profit per branch. The API must authorize the operations manager before executing it and bind the selected date range using an inclusive start and exclusive end.

```sql
SELECT "branchId",
       SUM("grossSyp" - "discountSyp" - "refundSyp") AS "netSalesSyp",
       SUM("grossSyp" - "discountSyp" - "refundSyp" - "netCostSyp") AS "profitSyp"
FROM "ProfitEvent"
GROUP BY "branchId";
```

### Dashboard and exports

The [reporting migration](../prisma/migrations/202612280004_reporting/migration.sql) extends `ProfitEvent` with sold and returned quantities. It checks the current manager role and branch inside `branch_report`. PostgreSQL filters rows before computing totals and conditionally projects financial fields. Calendar boundaries use midnight in Asia/Damascus through, but excluding, midnight after the last selected day. Sales, branches and products share the same event source. Stock and register sections instead use the current database snapshot.

The dashboard reads all sections in one statement. Individual JSON, CSV and PDF reports share the same query and column definitions. Text cells in CSV are quoted and potential spreadsheet formulas are escaped. PDF uses a separate local process and a fixed Typst template. The process receives the authorized table as JSON and never evaluates labels, search terms or record values as template code.

The [expense reporting migration](../prisma/migrations/202612300002_expense_reporting/migration.sql) aggregates payments by branch and category. Branch performance combines sales and cash expenses with UNION ALL before aggregation, so each invoice line and payment contributes exactly once. Only Operations receives profit after recorded expenses. Registers already include these expenses in their balances, and closing variances do not create cash movements.

## Implementation order

1. Build sign-in, session rotation and shared permissions. Test cross-branch denial and financial field omission with two branches.
2. Add branch, staff, warehouse, register and catalog management. Implement the movement ledger, low-stock alerts and adjustment approvals.
3. Add checkout, invoices, transfers, cross-branch returns and refunds. Test simultaneous retries and competing sales on the last unit.
4. Build the dashboard and both export formats. Compare English and Arabic outputs for identical filters, permissions and totals.
