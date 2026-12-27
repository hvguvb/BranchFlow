# Employee and manager API

## Try the disposable demo

Run `npm run api:demo` from the project root after installing the backend dependencies. Use a second PowerShell 7 window for the requests below. Enter the temporary password shown in the first window.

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

## Test without a running application database

With the backend dependencies installed, set `PG_BIN` to your local PostgreSQL server tools directory and run `npm run test:api`. Vitest and Supertest exercise the HTTP endpoints against an isolated database using PostgreSQL single-user mode. This checks the SQL and HTTP responses. It does not exercise the Prisma driver, network concurrency or a production deployment.
