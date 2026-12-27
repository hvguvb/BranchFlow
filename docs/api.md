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
| GET | /api/branches/:id/staff | Branch staff and roles |
| GET | /api/branches/:id/inventory | Warehouse quantities, damage, low-stock status and prices. Only operations sees costSyp. |
| GET | /api/branches/:id/sales-summary | Net sales and, for operations only, profitSyp |

Sales summaries require two ISO timestamps, for example `?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z`. The start is inclusive and the end exclusive. Money fields are decimal strings in SYP.

A token lasts 15 minutes. The session expires seven days after login. Refreshing preserves that deadline. Every protected read checks the session, account status and roles again. Sign-in is limited to 10 attempts per IP per minute per process. Use a shared limiter before scaling to multiple processes.

## Test without a running application database

With the backend dependencies installed, set `PG_BIN` to your local PostgreSQL server tools directory and run `npm run test:api`. Vitest and Supertest exercise the HTTP endpoints against an isolated database using PostgreSQL single-user mode. This checks the SQL and HTTP responses. It does not exercise the Prisma driver, network concurrency or a production deployment.
