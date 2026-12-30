BEGIN;

ALTER TYPE "MovementKind" ADD VALUE 'PURCHASE';

CREATE TABLE "PurchaseOrder" (
  id serial PRIMARY KEY,
  reference text NOT NULL UNIQUE CHECK (reference ~ '^[A-Z0-9][A-Z0-9._-]{0,63}$'),
  "branchId" int NOT NULL,
  "warehouseId" int NOT NULL,
  "supplierId" int NOT NULL REFERENCES "Supplier"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "supplierName" text NOT NULL,
  "orderedById" int NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "orderedAt" timestamptz(3) NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'ORDERED' CHECK (status IN ('ORDERED','RECEIVED','CANCELLED')),
  "closedById" int REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "closedAt" timestamptz(3),
  FOREIGN KEY ("warehouseId","branchId") REFERENCES "Warehouse"(id,"branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (("closedById" IS NULL)=(status='ORDERED') AND ("closedAt" IS NULL)=(status='ORDERED'))
);
CREATE INDEX "PurchaseOrder_branchId_id_idx" ON "PurchaseOrder" ("branchId",id);
CREATE INDEX "PurchaseOrder_warehouseId_status_idx" ON "PurchaseOrder" ("warehouseId",status);

CREATE TABLE "PurchaseLine" (
  id serial PRIMARY KEY,
  "orderId" int NOT NULL REFERENCES "PurchaseOrder"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "productId" int NOT NULL REFERENCES "Product"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  sku text NOT NULL,
  "productName" text NOT NULL,
  quantity int NOT NULL CHECK (quantity>0),
  "unitCostSyp" numeric(18,2) NOT NULL CHECK ("unitCostSyp">=0),
  UNIQUE ("orderId","productId")
);

-- The enum label becomes available at commit. Use text here during the migration.
ALTER TABLE "StockMovement" ADD COLUMN "purchaseLineId" int UNIQUE REFERENCES "PurchaseLine"(id)
  ON DELETE RESTRICT ON UPDATE RESTRICT, DROP CONSTRAINT movement_source,
  ADD CONSTRAINT movement_source CHECK (
    num_nonnulls("saleLineId","returnLineId","transferLineId","adjustmentId","purchaseLineId")
      = CASE WHEN kind='OPENING' THEN 0 ELSE 1 END AND
    CASE kind::text
      WHEN 'SALE' THEN "saleLineId" IS NOT NULL AND delta<0
      WHEN 'RETURN' THEN "returnLineId" IS NOT NULL AND delta>0
      WHEN 'DISPATCH' THEN "transferLineId" IS NOT NULL AND delta<0
      WHEN 'RECEIPT' THEN "transferLineId" IS NOT NULL AND delta>0
      WHEN 'ADJUSTMENT' THEN "adjustmentId" IS NOT NULL AND delta<>0
      WHEN 'PURCHASE' THEN "purchaseLineId" IS NOT NULL AND delta>0 AND condition='SELLABLE'
      ELSE kind='OPENING' AND delta>0 END);

CREATE FUNCTION purchase_details(target int, actor int) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',p.id,'reference',p.reference,'branchId',p."branchId",
    'warehouseId',w.id,'warehouse',w.name,'supplier',p."supplierName",'status',p.status,
    'orderedAt',p."orderedAt",'closedAt',p."closedAt",'lines',
    jsonb_agg(jsonb_build_object('productId',l."productId",'sku',l.sku,'name',l."productName",'quantity',l.quantity)
      || CASE WHEN is_active_operations(actor) THEN jsonb_build_object('unitCostSyp',l."unitCostSyp"::text)
         ELSE '{}'::jsonb END ORDER BY l.id))
    || CASE WHEN is_active_operations(actor) THEN jsonb_build_object('totalSyp',sum(l.quantity*l."unitCostSyp")::text)
         ELSE '{}'::jsonb END
  FROM "PurchaseOrder" p JOIN "Warehouse" w ON w.id=p."warehouseId"
  JOIN "PurchaseLine" l ON l."orderId"=p.id WHERE p.id=target GROUP BY p.id,w.id
$$;

CREATE FUNCTION log_purchase(target int, actor int, operation text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  snapshot jsonb := purchase_details(target,actor);
BEGIN
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    SELECT "branchId",actor,operation,'PurchaseOrder',id,jsonb_build_object(
      'reference',reference,'warehouseId',"warehouseId",'supplier',"supplierName",
      'lines',(SELECT jsonb_agg(jsonb_build_object('sku',sku,'name',"productName",'quantity',quantity) ORDER BY id)
               FROM "PurchaseLine" WHERE "orderId"=target))
    FROM "PurchaseOrder" WHERE id=target;
  RETURN snapshot;
END;
$$;

CREATE FUNCTION order_purchase(actor int, home int, depot int, vendor int, ref text, items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  requested jsonb;
  previous "PurchaseOrder"%ROWTYPE;
  vendor_name text;
  matched int;
  target int;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  SELECT jsonb_agg(jsonb_build_array(i."productId",i.quantity,i."unitCostSyp") ORDER BY i."productId")
    INTO requested FROM jsonb_to_recordset(items) i("productId" int,quantity int,"unitCostSyp" numeric)
    WHERE i."productId">0 AND i.quantity>0 AND i."unitCostSyp" BETWEEN 0 AND 9999999999999999.99
      AND i."unitCostSyp"=round(i."unitCostSyp",2)
    HAVING count(*) BETWEEN 1 AND 100 AND count(*)=jsonb_array_length(items) AND count(DISTINCT i."productId")=count(*);
  IF requested IS NULL THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  PERFORM pg_advisory_xact_lock(71305,hashtext(ref));
  SELECT * INTO previous FROM "PurchaseOrder" WHERE reference=ref;
  IF FOUND THEN
    IF previous."orderedById"<>actor OR previous."warehouseId"<>depot OR previous."branchId"<>home
      OR previous."supplierId"<>vendor OR requested IS DISTINCT FROM (
        SELECT jsonb_agg(jsonb_build_array("productId",quantity,"unitCostSyp") ORDER BY "productId")
        FROM "PurchaseLine" WHERE "orderId"=previous.id)
    THEN RETURN '{"error":"PURCHASE_CONFLICT"}'; END IF;
    RETURN jsonb_build_object('order',purchase_details(previous.id,actor),'created',false);
  END IF;
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  PERFORM id FROM "Warehouse" WHERE id=depot AND "branchId"=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"WAREHOUSE_NOT_FOUND"}'; END IF;
  SELECT name INTO vendor_name FROM "Supplier" WHERE id=vendor AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"SUPPLIER_NOT_FOUND"}'; END IF;
  PERFORM p.id FROM jsonb_to_recordset(items) i("productId" int)
    JOIN "Product" p ON p.id=i."productId" AND p.active
    JOIN "ProductSupplier" link ON link."productId"=p.id AND link."supplierId"=vendor
    ORDER BY p.id FOR SHARE OF p,link;
  GET DIAGNOSTICS matched = ROW_COUNT;
  IF matched<>jsonb_array_length(items) THEN RETURN '{"error":"SUPPLIER_PRODUCT_MISMATCH"}'; END IF;
  INSERT INTO "PurchaseOrder" (reference,"branchId","warehouseId","supplierId","supplierName","orderedById")
    VALUES (ref,home,depot,vendor,vendor_name,actor) RETURNING id INTO target;
  INSERT INTO "PurchaseLine" ("orderId","productId",sku,"productName",quantity,"unitCostSyp")
    SELECT target,p.id,p.sku,p.name,i.quantity,i."unitCostSyp"
    FROM jsonb_to_recordset(items) i("productId" int,quantity int,"unitCostSyp" numeric)
    JOIN "Product" p ON p.id=i."productId" ORDER BY p.id;
  RETURN jsonb_build_object('created',true,'order',log_purchase(target,actor,'CREATE'));
END;
$$;

CREATE FUNCTION finish_purchase(actor int, home int, target int, ref text, outcome text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  purchase "PurchaseOrder"%ROWTYPE;
BEGIN
  IF outcome='RECEIVED' THEN
    IF NOT return_actor(actor,home,'WAREHOUSE_MANAGER') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  ELSIF outcome='CANCELLED' THEN
    PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
    IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  ELSE RETURN '{"error":"INVALID_REQUEST"}';
  END IF;
  SELECT * INTO purchase FROM "PurchaseOrder" WHERE id=target AND "branchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"PURCHASE_NOT_FOUND"}'; END IF;
  IF purchase.reference IS DISTINCT FROM ref THEN RETURN '{"error":"PURCHASE_CONFLICT"}'; END IF;
  IF purchase.status<>'ORDERED' THEN
    IF purchase.status=outcome AND purchase."closedById"=actor THEN
      RETURN jsonb_build_object('order',purchase_details(target,actor));
    END IF;
    RETURN '{"error":"PURCHASE_CLOSED"}';
  END IF;
  IF outcome='RECEIVED' THEN
    PERFORM id FROM "Warehouse" WHERE id=purchase."warehouseId" AND "branchId"=home
      AND "archivedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"WAREHOUSE_NOT_FOUND"}'; END IF;
    PERFORM p.id FROM "Product" p JOIN "PurchaseLine" l ON l."productId"=p.id
      WHERE l."orderId"=target ORDER BY p.id FOR SHARE OF p;
    IF EXISTS (SELECT FROM "Product" p JOIN "PurchaseLine" l ON l."productId"=p.id
      WHERE l."orderId"=target AND NOT p.active) THEN RETURN '{"error":"PURCHASE_INACTIVE"}'; END IF;
    INSERT INTO "Stock" AS s ("warehouseId","productId",available)
      SELECT purchase."warehouseId","productId",quantity FROM "PurchaseLine"
      WHERE "orderId"=target ORDER BY "productId"
      ON CONFLICT ("warehouseId","productId") DO UPDATE SET available=s.available+excluded.available;
    INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","purchaseLineId")
      SELECT 'purchase:'||id,purchase."warehouseId","productId",'PURCHASE',quantity,'SELLABLE',actor,id
      FROM "PurchaseLine" WHERE "orderId"=target;
  END IF;
  UPDATE "PurchaseOrder" SET status=outcome,"closedById"=actor,"closedAt"=clock_timestamp() WHERE id=target;
  RETURN jsonb_build_object('order',log_purchase(target,actor,outcome));
EXCEPTION WHEN numeric_value_out_of_range THEN
  RETURN '{"error":"STOCK_OUT_OF_RANGE"}';
END;
$$;

CREATE OR REPLACE FUNCTION manage_branch(actor integer, target integer, changes jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  previous "Branch"%ROWTYPE;
  saved "Branch"%ROWTYPE;
  operation text;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF target IS NULL THEN
    INSERT INTO "Branch" (code, name) VALUES (changes->>'code', changes->>'name') RETURNING * INTO saved;
    operation := 'CREATE';
  ELSE
    SELECT * INTO previous FROM "Branch" WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
    operation := 'UPDATE';
    IF changes->>'archived' = 'true' THEN
      IF previous."archivedAt" IS NOT NULL THEN RETURN '{"error":"BRANCH_ARCHIVED"}'; END IF;
      IF EXISTS (SELECT FROM "Employee" WHERE "branchId"=target AND active)
        OR EXISTS (SELECT FROM "Stock" s JOIN "Warehouse" w ON w.id=s."warehouseId"
                   WHERE w."branchId"=target AND (s.available > 0 OR s.damaged > 0))
        OR EXISTS (SELECT FROM "PurchaseOrder" WHERE "branchId"=target AND status='ORDERED')
        OR EXISTS (SELECT FROM "Transfer" WHERE target IN ("fromBranchId","toBranchId") AND status='IN_TRANSIT')
        OR EXISTS (SELECT FROM "ReturnRequest" WHERE "branchId"=target AND status IN ('REQUESTED','INSPECTED','APPROVED'))
        OR EXISTS (SELECT FROM "Adjustment" a JOIN "Warehouse" w ON w.id=a."warehouseId"
                   WHERE w."branchId"=target AND a.decision='PENDING')
      THEN RETURN '{"error":"BRANCH_IN_USE"}'; END IF;
      operation := 'ARCHIVE';
    ELSIF previous."archivedAt" IS NOT NULL THEN
      IF changes->>'archived' IS DISTINCT FROM 'false' THEN RETURN '{"error":"BRANCH_ARCHIVED"}'; END IF;
      operation := 'RESTORE';
    END IF;
    UPDATE "Branch" SET code = coalesce(changes->>'code',code), name = coalesce(changes->>'name',name),
      "archivedAt" = CASE WHEN operation = 'ARCHIVE' THEN now() ELSE NULL END
    WHERE id=target RETURNING * INTO saved;
  END IF;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (saved.id, actor, operation, 'Branch', saved.id,
          jsonb_build_object('before', to_jsonb(previous), 'after', to_jsonb(saved)));
  RETURN to_jsonb(saved);
EXCEPTION WHEN unique_violation THEN
  RETURN '{"error":"BRANCH_CODE_EXISTS"}';
END;
$$;

CREATE OR REPLACE FUNCTION warehouse_in_use(warehouse_id integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM "Stock" WHERE "warehouseId" = warehouse_id AND (available > 0 OR damaged > 0))
      OR EXISTS (SELECT FROM "PurchaseOrder" WHERE "warehouseId"=warehouse_id AND status='ORDERED')
      OR EXISTS (SELECT FROM "Transfer" WHERE warehouse_id IN ("sourceId","destinationId") AND status = 'IN_TRANSIT')
      OR EXISTS (SELECT FROM "ReturnRequest" WHERE "warehouseId" = warehouse_id AND status IN ('REQUESTED','INSPECTED','APPROVED'))
      OR EXISTS (SELECT FROM "Adjustment" WHERE "warehouseId" = warehouse_id AND decision = 'PENDING')
$$;

COMMIT;
