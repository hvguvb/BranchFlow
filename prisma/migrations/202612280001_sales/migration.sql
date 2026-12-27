BEGIN;

-- Earlier invoices did not retain a product label. Use the catalog at migration
-- time once, then read all invoice fields exclusively from sale snapshots.
ALTER TABLE "SaleLine" ADD COLUMN sku text, ADD COLUMN "productName" text;
UPDATE "SaleLine" l SET sku=p.sku, "productName"=p.name
FROM "Product" p WHERE p.id=l."productId";
ALTER TABLE "SaleLine" ALTER COLUMN sku SET NOT NULL, ALTER COLUMN "productName" SET NOT NULL;

-- One customer-safe projection for checkout, retries and invoice reprints.
CREATE FUNCTION invoice_details(target integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'id',s.id, 'invoiceNo',s."invoiceNo", 'branchId',s."branchId",
    'warehouseId',s."warehouseId", 'registerId',s."registerId",
    'soldById',s."soldById", 'soldAt',s."soldAt", 'currency','SYP',
    'grossSyp',sum(l.quantity*l."unitPriceSyp")::text,
    'discountSyp',sum(l."discountSyp")::text,
    'totalSyp',sum(l.quantity*l."unitPriceSyp"-l."discountSyp")::text,
    'lines',jsonb_agg(jsonb_build_object(
      'id',l.id, 'productId',l."productId", 'sku',l.sku, 'name',l."productName",
      'quantity',l.quantity, 'unitPriceSyp',l."unitPriceSyp"::text,
      'discountSyp',l."discountSyp"::text,
      'totalSyp',(l.quantity*l."unitPriceSyp"-l."discountSyp")::text
    ) ORDER BY l."productId",l.id))
  FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id
  WHERE s.id=target GROUP BY s.id
$$;

-- Sale and refund amounts are separate sums to avoid multiplying either
-- when a register has several invoices and payments.
CREATE VIEW "RegisterBalance" AS
SELECT r.id, r."branchId", r.name, r."openingSyp",
  r."openingSyp" + coalesce((
    SELECT sum(l.quantity*l."unitPriceSyp"-l."discountSyp")
    FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id WHERE s."registerId"=r.id
  ),0) - coalesce((
    SELECT sum(l."refundSyp") FROM "Refund" f
    JOIN "ReturnLine" l ON l."returnId"=f."returnId" WHERE f."registerId"=r.id
  ),0) AS "balanceSyp"
FROM "Register" r;

CREATE FUNCTION open_register(actor integer, home integer, label text, opening numeric)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  saved jsonb;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
  IF NOT FOUND OR NOT (is_active_operations(actor) OR EXISTS (
    SELECT FROM "Employee" e JOIN "EmployeeRole" r ON r."employeeId"=e.id
    WHERE e.id=actor AND e."branchId"=home AND r.role='BRANCH_MANAGER'
  )) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  INSERT INTO "Register" ("branchId",name,"openingSyp") VALUES (home,label,opening)
  ON CONFLICT ("branchId",name) DO NOTHING
  RETURNING jsonb_build_object('id',id,'branchId',home,'name',name,
    'openingSyp',"openingSyp"::text,'balanceSyp',"openingSyp"::text) INTO saved;
  IF NOT FOUND THEN RETURN '{"error":"REGISTER_EXISTS"}'; END IF;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (home,actor,'CREATE','Register',(saved->>'id')::int,saved);
  RETURN saved;
END;
$$;

CREATE FUNCTION checkout_sale(actor integer, home integer, depot integer, till integer,
                              ref text, items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  ops boolean;
  previous "Sale"%ROWTYPE;
  requested jsonb;
  line record;
  units integer;
  price numeric;
  sale_id integer;
  receipt jsonb;
BEGIN
  -- Account changes lock this same employee before replacing roles or moving branches.
  PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  ops := is_active_operations(actor);
  IF NOT ops AND NOT EXISTS (
    SELECT FROM "Employee" e JOIN "EmployeeRole" r ON r."employeeId"=e.id
    WHERE e.id=actor AND e."branchId"=home AND r.role='SALES_STAFF'
  ) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 100
    OR ref IS NULL OR ref !~ '^[A-Z0-9][A-Z0-9._-]{0,63}$'
  THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  SELECT jsonb_agg(jsonb_build_array(i."productId",i.quantity,i."discountSyp") ORDER BY i."productId")
    INTO requested FROM jsonb_to_recordset(items) i("productId" int,quantity int,"discountSyp" numeric)
    WHERE i.quantity>0 AND i."productId">0 AND i."discountSyp" BETWEEN 0 AND 9999999999999999.99
      AND i."discountSyp"=round(i."discountSyp",2)
    HAVING count(*)=jsonb_array_length(items) AND count(DISTINCT i."productId")=count(*);
  IF requested IS NULL THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  IF NOT ops AND EXISTS (SELECT FROM jsonb_array_elements(items) i WHERE (i->>'discountSyp')::numeric>0)
    THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  -- Serialize only this reference. An identical retry succeeds even after sellout.
  PERFORM pg_advisory_xact_lock(71301,hashtext(ref));
  SELECT * INTO previous FROM "Sale" WHERE "invoiceNo"=ref;
  IF FOUND THEN
    IF previous."branchId"<>home OR previous."soldById"<>actor
      OR previous."registerId"<>till OR previous."warehouseId"<>depot
      OR requested IS DISTINCT FROM (
        SELECT jsonb_agg(jsonb_build_array("productId",quantity,"discountSyp") ORDER BY "productId")
        FROM "SaleLine" WHERE "saleId"=previous.id
      ) THEN RETURN '{"error":"INVOICE_CONFLICT"}'; END IF;
    RETURN jsonb_build_object('created',false,'invoice',invoice_details(previous.id));
  END IF;
  PERFORM id FROM "Register" WHERE id=till AND "branchId"=home FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"REGISTER_NOT_FOUND"}'; END IF;
  PERFORM id FROM "Warehouse" WHERE id=depot AND "branchId"=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"WAREHOUSE_NOT_FOUND"}'; END IF;
  -- Validate the entire basket before the first write. Lock in product order
  -- regardless of the order in which the cashier scanned the items.
  FOR line IN SELECT * FROM jsonb_to_recordset(items)
      AS i("productId" int,quantity int,"discountSyp" numeric) ORDER BY i."productId"
  LOOP
    SELECT "priceSyp" INTO price FROM "Product" WHERE id=line."productId" AND active FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"PRODUCT_NOT_FOUND"}'; END IF;
    IF line."discountSyp">price*line.quantity THEN RETURN '{"error":"INVALID_DISCOUNT"}'; END IF;
    SELECT available INTO units FROM "Stock"
      WHERE "warehouseId"=depot AND "productId"=line."productId" FOR UPDATE;
    IF NOT FOUND OR units<line.quantity THEN RETURN '{"error":"INSUFFICIENT_STOCK"}'; END IF;
  END LOOP;
  INSERT INTO "Sale" ("invoiceNo","branchId","warehouseId","registerId","soldById")
  VALUES (ref,home,depot,till,actor) RETURNING id INTO sale_id;
  INSERT INTO "SaleLine" ("saleId","productId",sku,"productName",quantity,"unitPriceSyp",
                          "unitCostSyp","discountSyp","grantedById")
    SELECT sale_id,p.id,p.sku,p.name,i.quantity,p."priceSyp",p."costSyp",i."discountSyp",
           CASE WHEN i."discountSyp">0 THEN actor END
    FROM jsonb_to_recordset(items) i("productId" int,quantity int,"discountSyp" numeric)
    JOIN "Product" p ON p.id=i."productId" ORDER BY p.id;
  UPDATE "Stock" b SET available=b.available-l.quantity FROM "SaleLine" l
    WHERE l."saleId"=sale_id AND b."warehouseId"=depot AND b."productId"=l."productId";
  INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","saleLineId")
    SELECT 'sale:'||id,depot,"productId",'SALE',-quantity,'SELLABLE',actor,id
    FROM "SaleLine" WHERE "saleId"=sale_id;
  receipt := invoice_details(sale_id);
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (home,actor,'CREATE','Sale',sale_id,receipt);
  RETURN jsonb_build_object('created',true,'invoice',receipt);
END;
$$;

COMMIT;
