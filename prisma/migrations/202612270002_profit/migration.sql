-- Internal reporting source. Only the operations manager's report can project costs.
-- Separate events preserve the original sale when several partial refunds occur.
CREATE VIEW "ProfitEvent" AS
SELECT s."branchId", s."soldAt" AS "occurredAt", l."productId",
       l.quantity * l."unitPriceSyp" AS "grossSyp",
       l."discountSyp", 0::numeric AS "refundSyp",
       l.quantity * l."unitCostSyp" AS "netCostSyp"
FROM "Sale" s JOIN "SaleLine" l ON l."saleId" = s.id
UNION ALL
SELECT s."branchId", f."paidAt", l."productId",
       0::numeric, 0::numeric, r."refundSyp", -r.received * l."unitCostSyp"
FROM "Refund" f
JOIN "ReturnRequest" q ON q.id = f."returnId" AND q.status = 'REFUNDED'
JOIN "ReturnLine" r ON r."returnId" = q.id
JOIN "SaleLine" l ON l.id = r."saleLineId"
JOIN "Sale" s ON s.id = l."saleId";
