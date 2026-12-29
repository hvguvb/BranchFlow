# BranchFlow

BranchFlow will help one company manage sales, stock and employees across its branches. The project will demonstrate full-stack development through a bilingual interface, server-side permissions and reports tied to daily operations.

## In scope

- Let employees sign in and enforce permissions by role and assigned branch.
- Manage branches, warehouses and employee accounts.
- Let managers view cash registers, inventory and staff within their branch access limits.
- Maintain products, categories and suppliers.
- Record sales, apply discounts, issue invoices and accept returns at any branch.
- Transfer inventory between branches and alert staff when stock runs low.
- Use Syrian pounds (SYP) for all monetary amounts, including invoices, refunds, dashboard figures and report exports.
- Show sales and top-selling products on the dashboard. Show gross profit only to the Branch Operations Manager.
- Support search and filters, and offer both CSV and PDF exports for every report.
- Record who added, changed or deleted each record in an audit log.
- Support English and right-to-left Arabic on desktop and mobile.

## Access and approvals

### Management hierarchy

The Branch Operations Manager oversees all branch managers. Each branch manager oversees one assigned branch.

| Permission | Branch manager | Branch Operations Manager |
| --- | --- | --- |
| View cash registers | Assigned branch only | All branches |
| Create registers and set opening balances | Assigned branch only | All branches |
| Complete checkout and issue invoices | No | All branches |
| View sales revenue | Assigned branch only | All branches |
| View inventory | Assigned branch only | All branches |
| View staff | Assigned branch only | All branches |
| Create, edit, archive or restore branches | No | Yes |
| Manage employee accounts, branch assignments and roles | No | Yes |
| View profit, purchasing costs and margins | No | All branches |
| Set or grant discounts | No | Yes |

For example, the Damascus branch manager can view the Damascus cash register, inventory and staff. Only the Branch Operations Manager can view those records for both Damascus and Aleppo and compare their profits.

### Branch access and actions

**Branch access.** Only the Branch Operations Manager can access other branches. Every other employee is limited to their assigned branch. Apply this rule on the server to individual records, searches, dashboard totals, reports, exports and the audit log.

**Financial visibility.** Only the Branch Operations Manager can see purchasing costs, profit and margins for individual products, branches or the company. This restriction applies to every other role, including accountants. Branch managers can see sales revenue, cash balances and inventory quantities for their assigned branch.

The server must omit restricted values from API responses, dashboards, reports, exports and audit log details for other roles. For example, a branch manager exporting a sales report can see revenue but cannot see the cost of goods sold or gross profit.

**Discounts.** Only the Branch Operations Manager can set or grant discounts, including discounts for a single branch.

**Cash sales.** Sales staff can complete checkout and reprint their own receipts at their assigned branch. The Branch Operations Manager can sell at any branch. Branch managers can review invoices and open registers at their assigned branch. Opening a register records the initial SYP balance and the responsible manager. Each permission comes from its own role, so a branch manager who also holds the sales staff role can sell locally.

**Branch and employee management.** Only the Branch Operations Manager can change branches, employee accounts or role assignments. Branch managers have read-only access to staff records at their assigned branch. Archiving a branch or deactivating an employee preserves their transaction and audit history.

**Branch accounting.** Accountants review branch invoices and register balances, export daily cash activity and record physical counts. A difference requires an explanation and leaves the ledger balance unchanged. Managers can review the latest count and daily cash activity. The paying branch records cash outflows even when a different branch issued the original invoice.

**Returns and refunds.** Employees can view the return details needed for their assigned step at their own branch. Only the branch manager can authorize a refund. Only the accountant can issue it after approval.

**Inventory adjustments.** Each request requires a documented reason and one independent approval. The branch manager reviews requests from the warehouse manager at the same branch. The Branch Operations Manager reviews requests from branch managers. Nobody can approve their own request, even if they hold multiple roles.

| Role | Branch access | Set or grant discounts | Return and refund actions | Initiate adjustments | Approve adjustments |
| --- | --- | --- | --- | --- | --- |
| Branch Operations Manager | All branches | Yes | None granted | No | Branch manager requests only |
| Branch manager | Own branch | No | Review and approve or reject returns | Yes | Own branch's warehouse manager requests only |
| Warehouse manager | Own branch | No | Inspect returned items | Yes | No |
| Accountant | Own branch | No | Issue approved refunds | No | No |
| Sales staff | Own branch | No | Initiate returns | No | No |
| Other employees | Own branch | No | None granted | No | No |

Unspecified permissions require a decision before they can be granted. Access to all branches does not automatically grant every action.

### Return and refund workflow

Customers can return a purchase at any branch. The branch that accepts the items handles all four steps, even when another branch made the sale.

1. **Sales staff** open a return against the original invoice and select the items and quantities the customer is returning.
2. **The warehouse manager** inspects the items and records their condition and the quantities received.
3. **The branch manager** reviews the relevant invoice lines and inspection, then approves or rejects the return. Approval authorizes the refund. Rejection closes the request without a refund.
4. **The accountant** issues the approved refund and records the payment reference. The server prevents a second payment for the same return.

The server checks the employee's branch, role and the return's current status at every step. It verifies the original invoice and limits total returns across all branches to the quantity sold on each invoice line. For a sale from another branch, staff can use the invoice reference to see only the item, quantity and refund details needed for their step. They cannot browse the selling branch's records.

The audit log links each action to the return and original invoice. It records the selling and receiving branches, employee, timestamp and outcome. Branch access rules apply to these entries.

### Cross-branch returns

When the refund is completed, the server applies both entries exactly once.

| Branch | Effect of the return |
| --- | --- |
| Receiving branch | Record the refund payment and add the returned units to this branch's inventory with their inspected condition. Leave its sales unchanged. |
| Original selling branch | Reduce net sales by the refunded amount against the original invoice. Leave its cash and inventory unchanged. |

For example, if a customer buys a product in Damascus and returns it in Aleppo, Aleppo pays the refund and receives the product. Only Damascus records the sales reduction.

### Inventory transfers between branches

Only warehouse managers can dispatch or confirm transfers, each at their assigned branch. Branch managers can monitor shipments involving their own branch. The Branch Operations Manager can monitor every branch. Neither management role alone grants permission to move stock.

1. **Dispatch.** When the sending branch dispatches the goods, the server deducts the shipped quantities from that branch's available stock and marks the transfer **In Transit**. Neither branch can sell those units while they are in transit.
2. **Receipt.** Only the receiving branch can confirm receipt. On confirmation, the server marks the transfer **Received**, removes the units from transit and makes them available for sale at the receiving branch.

The server applies each step exactly once, even if an employee submits it twice. The audit log records the transfer ID, both branches, products, quantities and the employee and timestamp for each step.

### Inventory adjustment example

The system shows 100 units. A physical count finds 95. The warehouse manager documents the discrepancy and requests a reduction of 5 units. The request has no effect on stock while pending or if rejected. If the branch manager approves, the system deducts 5 units exactly once, leaving 95 if there were no other movements. If the branch manager had submitted the request, only the Branch Operations Manager could approve it.

The audit log records the branch, requester, recorded and counted quantities, reason, reviewer, decision and timestamps.

## Dashboard gross profit

Only the Branch Operations Manager can view gross profit by branch or for the whole company. Calculate it in SYP for the selected reporting period.

**Gross profit = Gross sales − Discounts − Returns − Net cost of goods sold**

- Start with sales before discounts and returns. Deduct each discount once.
- For completed returns, deduct the amount actually refunded after discounts. Skip pending or rejected returns.
- Calculate net cost of goods sold by subtracting the original cost of returned units from the cost of units sold. For cross-branch returns, apply both the refund deduction and the cost reversal to the original selling branch only.

### Example in Syrian pounds

| Item | Amount (SYP) |
| --- | ---: |
| Gross sales | 10,000 |
| Discounts | −500 |
| Completed returns | −1,000 |
| **Net sales** | **8,500** |
| Net cost of goods sold | −5,000 |
| **Gross profit** | **3,500** |

## Report exports

The first release supports both formats in English and Arabic. Each export uses the report's selected language and active filters. For the same data and filters, both formats must show the same records and totals.

- **CSV:** Use UTF-8 for Arabic and English text. Keep monetary values numeric for spreadsheet calculations and label the relevant columns with SYP.
- **PDF:** Include the report title, applied filters and currency (SYP) in a print-ready layout. Use right-to-left text and table layout for Arabic.

Before generating either file, the server limits rows and totals to the user's authorized branches. It omits purchasing costs, cost of goods sold, profit and margins for everyone except the Branch Operations Manager.
