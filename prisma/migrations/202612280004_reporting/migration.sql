BEGIN;

-- Keep the original columns and their order for the existing sales summary.
-- Refunded units reverse revenue and original cost at the seller on payment day.
CREATE OR REPLACE VIEW "ProfitEvent" AS
SELECT s."branchId", s."soldAt" AS "occurredAt", l."productId",
       l.quantity * l."unitPriceSyp" AS "grossSyp",
       l."discountSyp", 0::numeric AS "refundSyp",
       l.quantity * l."unitCostSyp" AS "netCostSyp",
       l.quantity AS "soldUnits", 0 AS "returnedUnits"
FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id
UNION ALL
SELECT s."branchId", f."paidAt", l."productId",
       0::numeric, 0::numeric, r."refundSyp", -r.received*l."unitCostSyp",
       0, r.received
FROM "Refund" f
JOIN "ReturnRequest" q ON q.id=f."returnId" AND q.status='REFUNDED'
JOIN "ReturnLine" r ON r."returnId"=q.id
JOIN "SaleLine" l ON l.id=r."saleLineId"
JOIN "Sale" s ON s.id=l."saleId"
WHERE r.received>0;

-- Scope and search the rows before aggregating. Dashboard sections share one
-- PostgreSQL statement snapshot. A zero scope means all branches for Operations.
CREATE FUNCTION branch_report(actor int, scope int, kind text, first_day date, last_day date,
                              grain text, search_text text, preview boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  ops boolean := is_active_operations(actor);
  scope_name text;
  meta jsonb;
  result jsonb;
  start_at timestamptz := first_day::timestamp AT TIME ZONE 'Asia/Damascus';
  end_at timestamptz := (last_day+1)::timestamp AT TIME ZONE 'Asia/Damascus';
BEGIN
  IF NOT ops AND NOT EXISTS (
    SELECT FROM "Employee" e JOIN "EmployeeRole" r ON r."employeeId"=e.id
    JOIN "Branch" b ON b.id=e."branchId"
    WHERE e.id=actor AND e.active AND e."branchId"=scope AND b."archivedAt" IS NULL AND r.role='BRANCH_MANAGER'
  ) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF scope<>0 THEN
    SELECT name INTO scope_name FROM "Branch" WHERE id=scope;
    IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  END IF;
  meta := jsonb_build_object('report',kind,'currency','SYP','branchId',nullif(scope,0),
    'branch',scope_name,'q',search_text,'asOf',to_char(statement_timestamp() AT TIME ZONE 'Asia/Damascus',
      'YYYY-MM-DD HH24:MI:SS'),'timeZone','Asia/Damascus');
  IF kind='registers' THEN
    WITH filtered AS (
      SELECT b.name AS branch,r.id,r.name,r."openingSyp",r."balanceSyp"
      FROM "RegisterBalance" r JOIN "Branch" b ON b.id=r."branchId"
      WHERE (scope=0 OR b.id=scope) AND b."archivedAt" IS NULL
        AND strpos(lower(concat_ws(' ',b.code,b.name,r.name)),lower(search_text))>0
    )
    SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object(
      'branch',branch,'registerId',id,'register',name,'openingSyp',"openingSyp"::text,
      'balanceSyp',"balanceSyp"::text) ORDER BY branch,id),'[]'),
      'totals',jsonb_build_object('openingSyp',coalesce(sum("openingSyp"),0.00)::text,
        'balanceSyp',coalesce(sum("balanceSyp"),0.00)::text)) INTO result FROM filtered;
  ELSIF kind='low-stock' THEN
    WITH filtered AS (
      SELECT b.name AS branch,w.name AS warehouse,w.id AS depot,p.id,p.sku,p.name,
             s.available,s."lowThreshold" AS threshold
      FROM "Stock" s JOIN "Warehouse" w ON w.id=s."warehouseId"
      JOIN "Branch" b ON b.id=w."branchId" JOIN "Product" p ON p.id=s."productId"
      WHERE (scope=0 OR b.id=scope) AND b."archivedAt" IS NULL AND w."archivedAt" IS NULL
        AND p.active AND s.available<=s."lowThreshold"
        AND strpos(lower(concat_ws(' ',b.code,b.name,w.name,p.sku,p.name)),lower(search_text))>0
    )
    SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object(
      'branch',branch,'warehouseId',depot,'warehouse',warehouse,'productId',id,'sku',sku,
      'product',name,'available',available,'lowThreshold',threshold)
      ORDER BY available,branch,depot,id),'[]'),
      'totals',jsonb_build_object('alerts',count(*),'available',coalesce(sum(available),0),
        'lowThreshold',coalesce(sum(threshold),0))) INTO result FROM filtered;
  ELSIF kind IN ('sales','branches','products') THEN
    meta := meta || jsonb_build_object('from',first_day,'to',last_day);
    IF kind='sales' THEN meta := meta || jsonb_build_object('groupBy',grain); END IF;
    WITH facts AS (
      SELECT CASE kind
        WHEN 'branches' THEN jsonb_build_object('branchId',b.id,'code',b.code,'branch',b.name)
        WHEN 'products' THEN jsonb_build_object('productId',p.id,'sku',p.sku,'product',p.name)
        ELSE jsonb_build_object('period',to_char(e."occurredAt" AT TIME ZONE 'Asia/Damascus',
          CASE WHEN grain='month' THEN 'YYYY-MM' ELSE 'YYYY-MM-DD' END))
        END AS dimension,
        e."soldUnits" AS sold,e."returnedUnits" AS returned,e."grossSyp" AS gross,
        e."discountSyp" AS discount,e."refundSyp" AS refund,
        CASE WHEN ops THEN e."netCostSyp" END AS cost
      FROM "Branch" b LEFT JOIN "ProfitEvent" e ON e."branchId"=b.id
        AND e."occurredAt">=start_at AND e."occurredAt"<end_at
      LEFT JOIN "Product" p ON p.id=e."productId"
      WHERE (scope=0 OR b.id=scope)
        AND (e."productId" IS NOT NULL OR (kind='branches' AND b."archivedAt" IS NULL))
        AND strpos(lower(CASE WHEN kind='branches' THEN concat_ws(' ',b.code,b.name)
          ELSE concat_ws(' ',p.sku,p.name) END),lower(search_text))>0
    ), grouped AS (
      SELECT dimension,coalesce(sum(sold),0) AS sold,coalesce(sum(returned),0) AS returned,
        round(coalesce(sum(gross),0),2) AS gross,round(coalesce(sum(discount),0),2) AS discount,
        round(coalesce(sum(refund),0),2) AS refund,round(coalesce(sum(cost),0),2) AS cost
      FROM facts GROUP BY GROUPING SETS ((dimension),())
    ), measures AS (
      SELECT dimension, sold-returned AS units, gross-discount-refund AS net,
        jsonb_build_object('soldUnits',sold,'returnedUnits',returned,'netUnits',sold-returned,
          'grossSyp',gross::text,'discountSyp',discount::text,'refundSyp',refund::text,
          'netSalesSyp',(gross-discount-refund)::text)
          || CASE WHEN ops THEN jsonb_build_object('netCostSyp',cost::text,
            'profitSyp',(gross-discount-refund-cost)::text) ELSE '{}'::jsonb END AS metrics
      FROM grouped
    )
    SELECT jsonb_build_object('totals',(SELECT metrics FROM measures WHERE dimension IS NULL),
      'rows',coalesce((SELECT jsonb_agg(data ORDER BY position) FROM (
        SELECT dimension || metrics AS data,row_number() OVER (ORDER BY
          CASE WHEN kind='sales' THEN dimension->>'period' END,
          CASE WHEN kind='products' THEN units END DESC,
          net DESC,dimension->>'sku',dimension->>'code') AS position
        FROM measures WHERE dimension IS NOT NULL AND (NOT preview OR kind<>'products' OR units>0)
      ) ranked WHERE NOT preview OR kind<>'products' OR position<=10),'[]')) INTO result;
  ELSE
    RETURN '{"error":"INVALID_REQUEST"}';
  END IF;
  RETURN meta || result;
END;
$$;

COMMIT;
