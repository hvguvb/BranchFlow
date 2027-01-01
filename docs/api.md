# Employee and manager API

## Company and invoice settings

Only a Branch Operations Manager can read or change the company profile. Both routes require a bearer token. Other roles receive HTTP 403. A seller with invoice access can still read that invoice's heading.

- `GET /api/company` returns the current profile and its revision ID.
- `PATCH /api/company` accepts the full profile as JSON. Send the ID from the last read and all six settings. Use empty strings to clear optional text.

```json
{
  "id": 1,
  "name": "BranchFlow",
  "phone": "",
  "address": "Aleppo",
  "footer": "Thank you",
  "accent": "#235198",
  "showSeller": true
}
```

A name is required (120 characters maximum). Phone, address and footer allow up to 32, 180 and 240 characters respectively. Valid colors are `#077759`, `#235198`, `#7A3D75` and `#90451B`. Invalid input returns HTTP 400.

On success, keep the returned revision for the next edit. Repeating the current values returns the existing profile without an extra audit event. A stale ID with different values returns HTTP 409 (`SETTINGS_CHANGED`). Read the current version and review the differences before saving again.

Each new sale references the profile in effect at checkout. Reprints use that revision, including its seller ID visibility. The flag controls presentation only. Older sales without a revision retain the default header. To review changes, filter the Operations audit log by `entity=CompanySettings`.

## Try the disposable demo

Run `npm run api:demo` from the project root after installing the backend dependencies. Use a second PowerShell 7 window for the requests below. Enter the temporary password shown in the first window.

For the full web demo, run `npm run demo` instead and open [the role picker](http://127.0.0.1:5175). The disposable launcher adds a local `POST /api/auth/demo` handler for sample accounts only. It delegates to the standard login and uses a separate cookie. The configured API has no demo handler. The web demo uses a free API port, so use the standalone command above for the port 4001 examples.

```powershell
$base = 'http://127.0.0.1:4001/api'
$password = Read-Host 'Temporary demo password' -MaskInput
foreach ($email in 'ops@example.com', 'manager@example.com') {
  $body = @{ email = $email; password = $password } | ConvertTo-Json
  $authHeaders = @{ 'X-BranchFlow' = '1' }
  $login = Invoke-RestMethod -Method Post -Uri "$base/auth/login" -Body $body -ContentType 'application/json' -Headers $authHeaders -SessionVariable session
  $headers = @{ Authorization = "Bearer $($login.accessToken)" }
  Write-Output $email
  Invoke-RestMethod "$base/branches" -Headers $headers | ConvertTo-Json
  Invoke-RestMethod "$base/branches/2/inventory" -Headers $headers | ConvertTo-Json
  Invoke-RestMethod -Method Post -Uri "$base/auth/logout" -Headers $authHeaders -WebSession $session
}
Remove-Variable password, body, login, session, headers
```

The operations manager sees Damascus and Aleppo and the item's purchasing cost. The branch manager sees Aleppo only, with no purchasing cost. The sample server binds to loopback and runs one query at a time through the PostgreSQL single-user executable. It ignores `DATABASE_URL` and requires neither Docker nor Prisma. Use it only for temporary sample data.

## Local setup

Follow the [database setup](../README.md) first, including Prisma client generation. The root package owns Prisma. The backend package owns Express, TypeScript and its test runner. Run from the repository root.

```powershell
Push-Location backend
npm install
Pop-Location
npm run typecheck
node -p "require('crypto').randomBytes(32).toString('hex')"
```

Set the generated value as `JWT_SECRET` in the root `.env`. Keep it private. Use `NODE_ENV=development` for HTTP on localhost. Other modes use Secure cookies and require an HTTPS reverse proxy on the same origin. The server binds to 127.0.0.1 on port 4000 by default.

For a new, empty development database, run the one-time setup from PowerShell 7. It creates the first branch and operations manager under a database lock. It refuses to run once any employee exists. There is no public signup endpoint.

```powershell
$env:BRANCH_CODE = 'DAM'
$env:BRANCH_NAME = 'Damascus'
$env:ADMIN_NAME = Read-Host 'Manager name'
$env:ADMIN_EMAIL = Read-Host 'Manager email'
$env:ADMIN_PASSWORD = Read-Host 'Password (12 to 256 characters)' -MaskInput
try { npm run api:bootstrap } finally { Remove-Item Env:ADMIN_PASSWORD }
npm run api:start
```

## HTTP contract

All authentication POST requests require the header `X-BranchFlow: 1`. Keep the browser client and API on one origin. Use an HTTP-only, SameSite Strict cookie for refreshing and ending the current session. Send the access token as `Authorization: Bearer <token>` on protected reads.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | / | API name, status, health path and login method |
| GET | /health | Process health |
| POST | /api/auth/login | Submit JSON with email and password. Returns accessToken, tokenType and expiresIn. Sets the refresh cookie. |
| POST | /api/auth/refresh | Rotate the cookie and issue a new access token. Send once at a time. |
| POST | /api/auth/logout | Revoke the cookie's session and clear the cookie. Returns 204. |
| GET | /api/auth/me | Current employee, branch ID and roles |
| GET | /api/branches | Manager's own branch or all branches for operations |
| GET | /api/branches/:id | Active branch by ID |
| GET | /api/branches/:id/staff | Branch staff and roles |
| GET | /api/branches/:id/staff/:employeeId | Employee in the selected branch, including inactive accounts |
| GET | /api/branches/:id/inventory | Warehouse quantities, damage, low-stock status and prices. Only operations sees costSyp. |
| GET | /api/branches/:id/sales-summary | Net sales and, for operations only, profitSyp |

Sales summaries require two ISO timestamps, for example `?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z`. The start is inclusive and the end exclusive. Money fields are decimal strings in SYP.

A token lasts 15 minutes. The session expires seven days after login. Refreshing preserves that deadline. Every protected read checks the session, account status and roles again. Sign-in is limited to 10 attempts per IP per minute per process. Use a shared limiter before scaling to multiple processes.

## Notifications

Authenticated `GET /api/notifications` accepts no filters. Each row contains only `branchId`, `branch`, `kind` and a positive `count`. The endpoint derives current counts from one database snapshot and returns an empty list when there is no work. The badge sums the counts. There is no read state or separate message store.

| Kind | Scope and unit |
| --- | --- |
| low | Operations across branches, branch and warehouse managers locally. One active product per warehouse at or below its low-stock threshold. |
| adjust | Stock counts the employee can approve under the two-level review rule, excluding their own requests. |
| incoming, delivery | Local warehouse managers. Inbound transfers in transit and unreceived purchase orders. |
| inspect, review, refund | Local warehouse managers, branch managers and accountants respectively. One return per pending step. |
| voucher | Local accountants. Authorized supplier vouchers issued by another employee. |
| supplier | Operations. Received orders with money due and no pending voucher. |
| customer | Operations across branches and accountants locally. Customers with an outstanding invoice or opening debt, counted once. |

## Branch and employee management

Only the Branch Operations Manager may change records. Branch managers have read-only access to their own branch and staff. All routes require a bearer token. Send JSON for POST and PATCH. Unknown fields and empty updates are rejected.

| Method | Route | Operation |
| --- | --- | --- |
| POST | /api/branches | Create with `code` and `name` |
| PATCH | /api/branches/:id | Change code or name. Include `"archived": false` to restore an archived branch. |
| DELETE | /api/branches/:id | Archive a branch, retaining its code and history |
| GET | /api/branches?archived=true | List archived branches for operations |
| POST | /api/branches/:id/staff | Create with `name`, `email`, `password` and `roles` |
| PATCH | /api/branches/:id/staff/:employeeId | Update any creation fields, set `active` or move to a new `branchId` |
| DELETE | /api/branches/:id/staff/:employeeId | Deactivate the employee and revoke sessions |

Branch codes are unique, normalized to uppercase and contain 2–20 letters A–Z, digits, underscores or hyphens. Names accept 1–120 characters, including Arabic. Email addresses are lowercased. Passwords must contain 12–256 characters.

The `roles` array replaces the full assignment. Supply at least one distinct value from `OPERATIONS_MANAGER`, `BRANCH_MANAGER`, `WAREHOUSE_MANAGER`, `ACCOUNTANT`, `SALES_STAFF` and `EMPLOYEE`. Operations managers cannot change their own roles, active status or branch. Changing a password, email, branch, roles or account status revokes existing sessions. Set `active` to true to reactivate an account.

Creation returns 201, edits return 200 and successful deletion returns 204. Invalid input returns 400. Permission failures return 403. If an employee does not belong to the specified branch the server returns 404. Duplicate codes and emails return 409. Archiving returns 409 while active staff, stock, pending adjustments, open return requests or transfers in transit remain. The database records changes and audit entries in one transaction. A move records both the departure and the arrival.

### Try creating a branch and an employee

Run this in PowerShell 7 with the local demo running. It uses the temporary database. Restarting the demo resets it.

```powershell
$base = 'http://127.0.0.1:4001/api'
$auth = @{ 'X-BranchFlow' = '1' }
$credentials = @{ email = 'ops@example.com'; password = Read-Host 'Demo password' -MaskInput }
$login = Invoke-RestMethod "$base/auth/login" -Method Post -Headers $auth -Body ($credentials | ConvertTo-Json) -ContentType 'application/json' -SessionVariable session
$request = @{ Headers = @{ Authorization = "Bearer $($login.accessToken)" }; ContentType = 'application/json' }
try {
  $branch = Invoke-RestMethod "$base/branches" @request -Method Post -Body '{"code":"HOM","name":"Homs"}'
  $staffUrl = "$base/branches/$($branch.id)/staff"
  $employee = @{ name = 'Demo Employee'; email = 'staff@example.com'; roles = @('SALES_STAFF'); password = Read-Host 'New employee password' -MaskInput }
  $created = Invoke-RestMethod $staffUrl @request -Method Post -Body ($employee | ConvertTo-Json)
  Invoke-RestMethod "$staffUrl/$($created.id)" @request
} finally {
  Invoke-RestMethod "$base/auth/logout" -Method Post -Headers $auth -WebSession $session
  Remove-Variable credentials, employee, login, request, session -ErrorAction SilentlyContinue
}
```

## Warehouses, categories and suppliers

Use the bearer token from sign-in. The first release treats categories and suppliers as company-wide directories. Only the Branch Operations Manager can view these directories, see archived records or make changes. Branch managers can list and inspect active warehouses in their assigned branch.

| Collection | Creation fields | Example |
| --- | --- | --- |
| `/api/branches/:id/warehouses` | `name` | `{"name":"مستودع حلب"}` |
| `/api/categories` | `name` | `{"name":"Chargers"}` |
| `/api/suppliers` | `name`, optional `phone` | `{"name":"Parts Supply","phone":"+963 11 1234567"}` |

The same methods apply to each collection.

| Method | Path | Result |
| --- | --- | --- |
| GET | Collection | Active records sorted by name, optionally filtered by `?q=term`. Use `?archived=true` to list archived records instead. |
| GET | Collection plus `/:recordId` | One matching record, or 404 |
| POST | Collection | Create a record and return 201 |
| PATCH | Collection plus `/:recordId` | Edit the name or supplier phone. Send `{"phone":null}` to clear a phone number. |
| DELETE | Collection plus `/:recordId` | Archive the record and return 204 |
| PATCH | Collection plus `/:recordId` | Send `{"archived":false}` to restore the record. |

Warehouse names are unique within a branch. Category names are unique across the company. Archiving preserves the name and history. An archive request returns 409 for warehouses holding available or damaged stock, transfers in transit, pending adjustments or open returns. A category or supplier linked to an active product also returns 409.

To try the endpoints in the disposable demo, use the operations account and the `$base` and `$headers` variables from the sign-in example before logging out.

```powershell
$url = "$base/branches/2/warehouses"
$warehouse = Invoke-RestMethod $url -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"North annex"}'
Invoke-RestMethod "${url}?q=annex" -Headers $headers
Invoke-RestMethod "$url/$($warehouse.id)" -Method Delete -Headers $headers
Invoke-RestMethod "$url/$($warehouse.id)" -Method Patch -Headers $headers -ContentType 'application/json' -Body '{"archived":false}'
```

## Products and SKUs

The Branch Operations Manager manages the company catalog. Branch and warehouse managers see stocked items through the branch inventory endpoints below. Purchasing costs appear only for operations. Use JSON with a bearer token.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/products` | Filter by `q` (name or SKU), `categoryId`, `supplierId` or `archived=true` |
| GET | `/api/products/:id` | Read one product. Include `?archived=true` for an inactive item. |
| POST | `/api/products` | Create a product using the fields below |
| PATCH | `/api/products/:id` | Change selected fields or restore with `{"active":true}` |
| DELETE | `/api/products/:id` | Archive an unused product and retain its SKU and history |

```json
{
  "sku": "CBL-02",
  "name": "USB cable",
  "categoryId": 1,
  "supplierIds": [1],
  "priceSyp": "1500.00",
  "costSyp": "900.00"
}
```

SKUs are trimmed and normalized to uppercase. Use 1–64 letters A–Z, digits, dots, underscores or hyphens, starting with a letter or digit. Archived SKUs stay reserved. Use nonnegative SYP amounts with up to two decimal places. Decimal strings preserve full precision. Changes affect the catalog, leaving existing invoice lines unchanged. The optional `supplierIds` array replaces all supplier links when present. An empty array clears them.

A product cannot be archived with available or damaged stock, pending adjustments, transfers in transit or open returns. Restoring it requires an active category and active suppliers. Include replacement links in the restore request if needed.

## Warehouse stock and counts

Use the prefix `/api/branches/:id/inventory` for every path in this table. Operations can inspect all branches. Branch and warehouse managers are limited to their assigned branch. Warehouse managers see only their own adjustment requests.

| Method | Relative path | Request or result |
| --- | --- | --- |
| GET | `/` | Stock by warehouse, including available and damaged units, selling price, threshold and alert status |
| GET | `/alerts` | Current rows where available units are at or below the threshold |
| GET | `/movements` | Posted movements, newest first, with current product name, SKU and warehouse name |
| POST | `/stock` | Operations opens a balance once with `warehouseId`, `productId`, `available` and optional `lowThreshold` (default 0) |
| PATCH | `/stock` | Operations updates `lowThreshold` for a `warehouseId` and `productId` pair |
| POST | `/adjustments` | Submit a physical count for available units and a reason |
| GET | `/adjustments` | Review history with `canReview`, current product name, SKU and warehouse name. Filter by `decision=PENDING`, `APPROVED` or `REJECTED`. |
| PATCH | `/adjustments/:id` | Decide with `{"decision":"APPROVED"}` or `{"decision":"REJECTED"}` |

All collection reads support `warehouseId` and `productId` filters. Inventory and alert reads also support `q` for a product name or SKU. Alerts are computed on request. A zero balance with a zero threshold is out of stock and appears in alerts.

### Try a count in the demo

1. Sign in as `warehouse@example.com`. GET `/api/branches/2/inventory/alerts` shows two cables at the threshold of two.
2. POST the following JSON to `/api/branches/2/inventory/adjustments`. Save the returned ID. The recorded balance stays at two.
3. Sign in as `manager@example.com`. PATCH `/api/branches/2/inventory/adjustments/:id` with `{"decision":"APPROVED"}`. Check the movement history for a single deduction of one.
4. If the branch manager submits a count, sign in as `ops@example.com` to review it instead.

```json
{"warehouseId":2,"productId":1,"recorded":2,"counted":1,"reason":"Shelf count found one cable"}
```

The server takes the recorded quantity from stock. Supply `recorded` as an optional check against stale data. If both manager roles apply, the default is `BRANCH_MANAGER`. Specify `requestedAs` to select either role held at that branch. Nobody can review their own request. An approval adds the difference between counted and recorded to the latest balance. Rejection posts no movement.

A duplicate opening, pending count, stale count, second decision or out-of-range result returns 409. If approval would make stock negative, the request stays pending for rejection and a fresh count.

## Audit log

`GET /api/audit` returns `entries` and `hasMore`. Each page holds up to 25 events, newest first. Only branch managers and Operations can read the log. Operations can omit `branchId` for all events, supply a branch ID or use `company` for records without a branch. Branch managers always get their own branch and receive HTTP 403 for a different scope.

Filter with `entity`, `action`, `q` and optional inclusive `from` and `to` dates in YYYY-MM-DD format (Asia/Damascus). For example, `/api/audit?entity=Transfer&action=DISPATCH&q=MOVE-101` finds the demo dispatch. For the next page, retain the filters and send the last entry's `occurredAt` and `id` as URL-encoded `beforeTime` and `beforeId`. Both cursor fields are required together.

Each entry includes the recorded event and record IDs, action, entity, timestamp, branch, visible actor, and selected fields in `facts`, `before`, `after` and `lines`. Branch and actor names reflect current directory names. Branch managers see a null actor name and ID for employees outside their branch. The response omits raw audit JSON, credentials, email addresses, payment references, cost and profit fields.

## Inventory transfers

Use `/api/branches/:branchId/transfers` with a bearer token. Only warehouse managers can move stock. Use the sender's branch ID for dispatch and the receiver's for confirmation. Warehouse managers and branch managers can read transfers involving their own branch. Operations can read either side across all branches.

| Method | Relative path | Behavior |
| --- | --- | --- |
| GET | `/warehouses` | Active warehouse IDs and names at this branch. The receiving team can share its branch and warehouse IDs with the sender. |
| POST | `/` | Dispatch 1–100 distinct products with positive whole quantities from one warehouse. |
| GET | `/` | Up to 50 shipments by descending ID. Filter by exact `reference`, `status=IN_TRANSIT` or `RECEIVED`, and `direction=INBOUND` or `OUTBOUND`. Continue with `beforeId`. |
| GET | `/:id` | Shipment status, route, timestamps, original SKUs, product names and quantities. |
| GET | `/in-transit` | Incoming and outgoing units grouped by local warehouse and product, including items with no local stock row yet. |
| POST | `/:id/receive` | Confirm the entire shipment using its original reference. This adds the dispatched quantities to the receiving warehouse. |

The initial dispatch returns HTTP 201. Repeating the same dispatch with the same employee, reference, route and quantities returns the existing shipment with HTTP 200. Line order does not matter. Receipt and its exact retries return HTTP 200. An incompatible retry returns HTTP 409. References follow the invoice number rules and must be unique across transfers.

A shortfall on any line returns HTTP 409 `INSUFFICIENT_STOCK` and leaves the whole order unchanged. Damaged stock cannot be shipped. A receiving balance that would exceed the database limit returns HTTP 409 `STOCK_OUT_OF_RANGE` and the shipment stays in transit. Receipt is all-or-nothing. If the delivery differs from the manifest, leave it unconfirmed until the discrepancy is resolved.

### Try a transfer in the demo

1. Start a fresh `npm run api:demo`. Sign in as `damascus@example.com`. POST this body to `/api/branches/1/transfers` and save the returned `id`.

```json
{
  "reference": "DAM-ALP-001",
  "sourceId": 1,
  "toBranchId": 2,
  "destinationId": 2,
  "lines": [{ "productId": 1, "quantity": 5 }]
}
```

2. Sign in as `warehouse@example.com` in Aleppo. GET `/api/branches/2/transfers?direction=INBOUND&status=IN_TRANSIT`. Compare the shipment with the delivery.
3. POST `{"reference":"DAM-ALP-001"}` to `/api/branches/2/transfers/:id/receive`, replacing `:id` with the saved ID. Repeat once to verify that the balance stays at seven.

| Stage | Damascus available | In transit | Aleppo available |
| --- | ---: | ---: | ---: |
| Before dispatch | 40 | 0 | 2 |
| Dispatched | 35 | 5 | 2 |
| Received | 35 | 0 | 7 |

## Purchase orders

Use `/api/branches/:branchId/purchases` with a bearer token. Operations can choose a branch. Branch managers and warehouse managers can read orders in their own branch. Only Operations receives `totalSyp` and `lines[].unitCostSyp`. The supplier name is visible to the receiving team, while contact information is excluded.

| Method | Relative path | Behavior |
| --- | --- | --- |
| GET | `/` | Latest 50 orders. Filter by `status=ORDERED\|RECEIVED\|CANCELLED`, `q` for reference, supplier or warehouse, and `beforeId` for older entries. |
| GET | `/options` | Operations only. Active warehouses in this branch and active product-supplier links with default costs. |
| POST | `/` | Operations only. Record an internal order with 1 to 100 distinct product lines and an exact SYP unit cost for each. |
| POST | `/:id/receive` | Warehouse manager at the destination only. Confirm all lines with the original reference. |
| POST | `/:id/cancel` | Operations only. Cancel a pending order with the original reference. |

Example creation body for Aleppo in the demo

```json
{"reference":"PO-1020","warehouseId":2,"supplierId":2,"lines":[{"productId":2,"quantity":5,"unitCostSyp":"58000.00"}]}
```

For receipt or cancellation send `{"reference":"PO-1020"}` using the returned order ID in the path. Do not send quantities again. The initial creation returns 201. Retrying the same reference and payload as the same actor returns the existing order with 200. Conflicting reuse returns 409. Receipt and cancellation lock the same order. Only the original actor can replay the completed transition. Receipt posts a positive PURCHASE movement per line and leaves existing damaged units and alert thresholds intact. Overflow or an inactive product rejects the entire receipt. Neither operation changes cash or catalog costs.

## Supplier accounts

Use `/api/branches/:branchId/payables`. Operations can choose any active branch. Local accountants can only access their branch's voucher list and record payment. Employees with both roles cannot pay their own authorization.

| Method | Relative path | Behavior |
| --- | --- | --- |
| GET | `/` | Operations sees received orders, historical supplier name, supplier ID, total, paid, outstanding and voucher history. |
| POST | `/` | Operations authorizes a voucher, e.g. `{"orderId":3,"reference":"SP-1020","amountSyp":"45000.50"}`. |
| GET | `/vouchers` | Local accountants see voucher references, suppliers, authorized amounts, state and timestamps. Line items and order balances are excluded. |
| POST | `/:id/cancel` | Operations cancels an unpaid voucher using `{"reference":"SP-1020"}`. |
| POST | `/:id/pay` | Local accountant records the authorized amount using the voucher ID, e.g. `{"reference":"SP-1020","registerId":1,"day":"2026-12-31"}`. Use the current Damascus date. |

The order must be received. Only one voucher may be AUTHORIZED per order. A PAID voucher reduces both cash and debt. CANCELLED vouchers remain in history. Posting requires an open register in the receiving branch and sufficient cash. Never submit an amount on the payment route. A first authorization returns 201. Exact retries by the same actor return 200 with `replay: true`. Conflicting references, duplicate pending authorizations, overpayments, closed vouchers, insufficient cash and stale days return 409. A missing or out-of-scope voucher returns 404 after role and branch checks.

## Customers and credit

Under `/api/branches/:id/sales`, Operations and local accountants can access the following customer records. Phone numbers are unique per branch.

| Method | Path | Body or result |
| --- | --- | --- |
| GET | `/customers` | Accounts with contact details, balance, invoices, down payments, collections and credits from returns. |
| POST | `/customers` | `{"name":"Rami","phone":"+963900000001"}` |
| PATCH | `/customers/:id` | Send name, international phone and boolean `active`. Inactive accounts can still be settled. |
| POST | `/customers/collections` | Local accountant only. Send `{"saleId":1,"registerId":1,"amountSyp":"1000.00","reference":"RC-1","day":"2026-12-31"}` with the current Damascus business date. |

On creation or update, you can also send `"openingDebtSyp":"150000.00"` once. Omission or zero leaves the debt unchanged. A second positive opening returns 409 `OPENING_EXISTS` and rolls back any accompanying edits. Each customer has a nullable `opening` with the amount, date, collections and remaining debt. The account total includes the opening balance and all invoice balances.

To post a collection against this debt, replace `saleId` with `openingCustomerId` set to the customer's ID. Exactly one of those fields is required. Both use the same reference, register, permissions and business-day checks. No sale, stock movement or cash receipt is created when the debt is entered.

For credit, include `"credit":{"customerId":1,"depositSyp":"0.00"}` in the normal sale request. The down payment must be nonnegative and strictly below the discounted total. Omit the entire field for cash. A replay cannot change the tender or customer. Checkout lists active customer IDs, names and last four phone digits. The printed receipt retains the original name and down payment.

A collection requires a positive amount at most equal to the current invoice debt. An identical retry of its reference returns 200, a new collection returns 201 and conflicting reuse returns 409. Receipts in the cash book include cash sales, down payments and collections on their transaction dates. The selling branch recognizes the sale only once.

For credit returns the accountant queue includes `offsetSyp` and `cashRefundSyp`. Echo the latter as `expectedCashSyp` (string) on the refund request. If the split has changed, refresh the queue after 409 `REFUND_CHANGED`. The original return value remains `refundSyp`.

## Cash sales and invoices

Use `/api/branches/:id/sales` with a bearer token. Sales staff, accountants and branch managers are limited to their assigned branch. Operations can review or sell across branches. Recording counts, expenses or closings requires the local accountant role.

| Method | Relative path | Access and behavior |
| --- | --- | --- |
| POST | `/registers` | Managers create a register with `{"name":"Main","openingSyp":"10000.00"}`. Opening cash defaults to zero. Names are unique per branch. |
| GET | `/registers` | Managers and accountants see opening and current SYP balances and the latest cash count, if any. Closed registers include `closedToday: true`. |
| GET | `/cash?day=2026-01-01` | Managers and accountants see receipts after discounts, paid refunds, supplier payments, expenses and net cash flow by Damascus day. JSON includes `closings` with expected and counted cash, variance, actor, time and note. Supports `lang=en\|ar` and `format=json\|csv\|pdf`. |
| POST | `/cash/counts` | Local accountants record a physical count, e.g. `{"registerId":1,"expectedSyp":"1000.00","countedSyp":"995.50","note":"Missing change"}`. A difference requires a note. A changed balance returns 409. Counts are audit records and leave cash balances unchanged. |
| POST | `/cash/expenses` | Local accountant only. Example body `{"registerId":1,"day":"2026-12-30","reference":"EXP-152","amountSyp":"125.50","category":"TRANSPORT","note":"Courier receipt 152"}`. Use today's Damascus date. |
| POST | `/cash/closings` | Local accountant only. Send the count fields plus today's Damascus `day` as YYYY-MM-DD. Records a final count and closes that register until the next Damascus day. |
| GET | `/checkout` | Sales staff and Operations see register choices and available products by warehouse with selling prices. |
| POST | `/` | Sales staff and Operations issue a cash or credit invoice. Only Operations can grant a nonzero discount. |
| GET | `/` | Managers and accountants see up to 50 sales in descending ID order. Use `beforeId` for the next page or `invoiceNo` for an exact lookup. |
| GET | `/:saleId` | Managers and accountants can read branch receipts. Sales staff can reprint receipts they issued. |
| GET | `/invoice/:invoiceNo` | Look up one exact invoice number with the same branch and seller checks as lookup by ID. |

Expense categories are `RENT`, `UTILITIES`, `TRANSPORT`, `SUPPLIES`, `MAINTENANCE` and `OTHER`. Amounts must be positive and cannot exceed available cash. Reuse the same reference and body after a lost response. An identical expense or closing returns 200 on retry, and the original write returns 201. Conflicting references, changed balances, stale days, insufficient cash and new postings to a closed register return 409. An existing invoice or refund can still be retrieved by retrying the original request.

A closing preserves the recorded balance and freezes new cash movements on that register for the remainder of the day. The checkout and refund selectors omit closed registers. The daily movement exports separate expenses from refunds. Net cash flow is receipts less refunds, supplier payments and expenses. The separate `supplierPaidSyp` column counts payments once without treating them as operating expenses. A closing is a snapshot and contributes no movement.

### Try checkout in the demo

Start a fresh demo and sign in as `ops@example.com`. Send this JSON to `POST /api/branches/2/sales` with the access token. The two cables cost 1,000 SYP before a single line discount of 50 SYP. The receipt total is 950 SYP and the Aleppo warehouse has zero cables left.

```json
{
  "invoiceNo": "ALP-DEMO-002",
  "warehouseId": 2,
  "registerId": 1,
  "lines": [{ "productId": 1, "quantity": 2, "discountSyp": "50.00" }]
}
```

Use a unique invoice number across branches. It is trimmed and uppercased, with the same character rules as a SKU. Include 1–100 distinct products from a single warehouse. Each quantity must be a positive integer. Omit `discountSyp` for zero. Prices come from the catalog at checkout. The response includes the receipt ID, timestamp, line snapshots and exact SYP totals. The sales summary includes profit only for Operations.

The React client sends each line's quoted unit price as `expectedPriceSyp`. This optional check rejects a new sale with HTTP 409 `PRICE_CHANGED` if any quoted price differs from the locked catalog price. The server always determines the selling price.

Expect HTTP 201 on creation. Retry the same request with the same seller and invoice number to recover the original receipt with HTTP 200, even after sellout or a price change. Changing the seller, branch, till, warehouse, product, quantity or discount returns HTTP 409 `INVOICE_CONFLICT`. Reordering lines is safe. An unavailable quantity returns HTTP 409 `INSUFFICIENT_STOCK` and leaves the entire basket unposted. A discount above the line gross returns HTTP 400 `INVALID_DISCOUNT`.

## Returns and refunds

Use `/api/branches/:id/returns` at the **receiving branch** with the bearer token for the current step. Each action requires its local role. Operations access alone grants no return actions. The invoice can come from any selling branch.

| Role | Method and relative path | Purpose |
| --- | --- | --- |
| Sales staff | GET `/lookup?invoiceNo=ALP1` | Look up one exact invoice. Each line shows its ID, original SKU and name, remaining quantity and refundable SYP for that quantity. |
| Sales staff | GET `/warehouses` | Select an active local warehouse by ID and name. |
| Sales staff | POST `/` | Reserve 1–100 distinct lines from one invoice with a unique return reference. |
| Warehouse manager | GET `/?status=REQUESTED` | Find requests awaiting inspection. This list omits financial details. |
| Warehouse manager | PATCH `/:returnId/inspection` | Report every requested line once with its received quantity and condition. |
| Branch manager | GET `/?status=INSPECTED` | Review the inspection and server-calculated refund. |
| Branch manager | PATCH `/:returnId/review` | Submit `APPROVED` or `REJECTED`. Only rejection is available when nothing arrived. |
| Accountant | GET `/?status=APPROVED` | Find approved refunds and the exact amounts to pay. |
| Accountant | GET `/registers` | Select a local register by ID and name. |
| Accountant | POST `/:returnId/refund` | Settle the return using a unique reference. Include the expected cash remainder for credit invoices. |

Queues return up to 50 pending records in ascending ID order. Continue with `afterId`. For each invoice line, `received` can range from zero to the requested quantity. Use `SELLABLE` or `DAMAGED`. If identical units have different conditions, use separate return requests for each condition. Unreceived units become eligible for another request immediately. Rejection releases all remaining reservations.

Return and payment references follow the invoice number format. The first creation and payment return HTTP 201. An identical retry by the same employee returns HTTP 200 with `replay: true`. Retry the original reference and payload if the response is lost. A conflicting reference, over-return, incompatible decision or payment before approval returns HTTP 409. Inspection and review each return HTTP 200. An archived product needs to be restored before starting a return.

### Try a partial return in the demo

Start a fresh `npm run api:demo` and use the temporary password printed in the terminal. The sample invoice `ALP1` has two USB-C cables at 500 SYP each. Use the ID from the first response in the following paths. Sign in separately for each step.

| Sign in as | Method and path | JSON body |
| --- | --- | --- |
| `sales@example.com` | POST `/api/branches/2/returns` | `{"reference":"R-01","invoiceNo":"ALP1","warehouseId":2,"lines":[{"saleLineId":1,"quantity":2}]}` |
| `warehouse@example.com` | PATCH `/api/branches/2/returns/:returnId/inspection` | `{"lines":[{"saleLineId":1,"received":1,"condition":"DAMAGED"}]}` |
| `manager@example.com` | PATCH `/api/branches/2/returns/:returnId/review` | `{"decision":"APPROVED"}` |
| `accountant@example.com` | POST `/api/branches/2/returns/:returnId/refund` | `{"registerId":1,"paymentRef":"CASH-01"}` |

The recorded refund is 500 SYP. The North register drops by 500 SYP. Aleppo warehouse #2 still has two sellable cables and now has one damaged cable. Repeat the last request to verify that the same refund ID comes back and those balances remain unchanged.

## Dashboard and reports

Use a manager's bearer token. The Branch Operations Manager defaults to all branches and can select a single `branchId`. A branch manager defaults to their own branch and receives HTTP 403 for any other branch. Only Operations receives net cost and gross profit, including in empty reports and exported headers.

GET `/api/dashboard?month=2026-01&lang=ar` returns six sections from one database snapshot. Each section includes localized column labels, data rows, totals and effective filters. GET `/api/reports/:report` returns a single full report. Choose `format=json` (default), `csv` or `pdf` on the individual report route. Set `lang=en` (default) or `ar` for either route.

| Report | Contents | Individual report search with `q` |
| --- | --- | --- |
| `sales` | Sales and paid returns by active day or month. Use `groupBy=day` or `groupBy=month` here or on the dashboard. | Product name or SKU |
| `branches` | Branches ranked by net sales, including active branches with no activity | Branch code or name |
| `products` | Products ranked by net units sold, then net sales. Dashboard rows show the first ten with positive net units. Totals and the full report cover all matching activity. | Product name or SKU |
| `expenses` | Payments and SYP amount by paying branch and category | Exact category code, e.g. `TRANSPORT` |
| `low-stock` | Current sellable quantities at or below their thresholds, by warehouse | Branch, warehouse, SKU or product |
| `registers` | Opening cash and current balance at each register | Branch or register |

The expense report returns `category`, a localized `categoryLabel`, `expenseCount` and `expenseSyp` per branch and category. For example, `GET /api/reports/expenses?branchId=2&q=TRANSPORT&lang=ar&format=csv` exports transport costs at branch 2 for the current month. An empty category filter includes all categories. Payment notes and references remain in daily cash activity.

The branch report includes `expenseSyp` on each row and in its totals. Operations also receives `profitAfterExpensesSyp` equal to `profitSyp` minus `expenseSyp`. Payments belong to the paying branch at their recorded time. Counts and closings do not reduce earnings. Sales and product reports retain their gross profit measures.

Use one calendar filter on the dashboard or the first four reports. Choose `day=2026-01-15`, `month=2026-01` or both `from=2026-01-01&to=2026-01-15`. Dates are inclusive in Asia/Damascus. The default is the current month. The older sales-summary endpoint still uses timestamps with an exclusive end. Register balances and stock alerts are current as of `asOf` and stay independent of the sales period. Their individual routes reject date filters.

The API returns exact decimal strings in SYP. CSV uses UTF-8, numeric amounts and SYP headers. PDF uses a local Typst renderer, an A4 layout and right-to-left tables in Arabic. Both include all matching report rows and totals. Search matches a case-insensitive substring before aggregation. Product names and SKUs use the current catalog, while financial values use the original invoice.

### Try reporting in the demo

On a fresh demo, sign in as `ops@example.com` and pass the bearer token in `$headers` as in the sign-in example. The January 2026 sample sale in Aleppo has 1,000 SYP net sales and 600 SYP profit. Signing in as `manager@example.com` shows the same local sales without the profit fields.

```powershell
$base = 'http://127.0.0.1:4001/api'
Invoke-RestMethod "$base/dashboard?month=2026-01" -Headers $headers | ConvertTo-Json -Depth 8
Invoke-WebRequest "$base/reports/branches?month=2026-01&lang=ar&format=pdf" -Headers $headers -OutFile branches-ar.pdf
Invoke-WebRequest "$base/reports/products?month=2026-01&lang=en&format=csv" -Headers $headers -OutFile products-en.csv
```

## Test without a running application database

With the backend dependencies installed, set `PG_BIN` to your local PostgreSQL server tools directory and run `npm run test:api`. Vitest and Supertest exercise the HTTP endpoints against an isolated database using PostgreSQL single-user mode. This checks the SQL and HTTP responses. It does not exercise the Prisma driver, network concurrency or a production deployment.
