BEGIN;

-- Preserve the labels scanned by the sender, including across later SKU edits.
ALTER TABLE "TransferLine" ADD COLUMN sku text, ADD COLUMN "productName" text;
UPDATE "TransferLine" l SET sku=p.sku, "productName"=p.name
FROM "Product" p WHERE p.id=l."productId";
ALTER TABLE "TransferLine" ALTER COLUMN sku SET NOT NULL, ALTER COLUMN "productName" SET NOT NULL;

CREATE FUNCTION transfer_details(target int) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',t.id,'reference',t.reference,'status',t.status,
    'fromBranchId',t."fromBranchId",'toBranchId',t."toBranchId",
    'sourceId',t."sourceId",'destinationId',t."destinationId",
    'dispatchedAt',t."dispatchedAt",'receivedAt',t."receivedAt",
    'lines',jsonb_agg(jsonb_build_object('id',l.id,'productId',l."productId",'sku',l.sku,
      'name',l."productName",'quantity',l.quantity) ORDER BY l."productId"))
  FROM "Transfer" t JOIN "TransferLine" l ON l."transferId"=t.id
  WHERE t.id=target GROUP BY t.id
$$;

-- Both branches have an independent audit trail. The shared document has no
-- employee details or financial fields. The event identifies its local actor.
CREATE FUNCTION log_transfer(target int, actor int, step text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  document jsonb := transfer_details(target);
BEGIN
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    SELECT b,actor,step,'Transfer',target,document FROM "Transfer" t
    CROSS JOIN LATERAL unnest(ARRAY[t."fromBranchId",t."toBranchId"]) b WHERE t.id=target;
  RETURN document;
END;
$$;

-- Management updates take an exclusive lock before changing a user's branch
-- or roles. Recheck both after acquiring the shared lock for this action.
CREATE FUNCTION transfer_actor(actor int, home int)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active AND "branchId"=home FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM "EmployeeRole"
    WHERE "employeeId"=actor AND role='WAREHOUSE_MANAGER') THEN RETURN false; END IF;
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION dispatch_transfer(actor int, home int, remote int, source_depot int,
                                  dest_depot int, ref text, items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  previous "Transfer"%ROWTYPE;
  requested jsonb;
  line record;
  units int;
  matched int;
  target int;
BEGIN
  IF NOT transfer_actor(actor,home) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF remote=home THEN RETURN '{"error":"SAME_BRANCH"}'; END IF;
  IF ref IS NULL OR ref !~ '^[A-Z0-9][A-Z0-9._-]{0,63}$' OR jsonb_typeof(items) IS DISTINCT FROM 'array'
    THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  SELECT jsonb_agg(jsonb_build_array(i."productId",i.quantity) ORDER BY i."productId")
    INTO requested FROM jsonb_to_recordset(items) i("productId" int,quantity int)
    WHERE i."productId">0 AND i.quantity>0 HAVING count(*) BETWEEN 1 AND 100
      AND count(*)=jsonb_array_length(items) AND count(DISTINCT i."productId")=count(*);
  IF requested IS NULL THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  -- Compare the original manifest before checking balances. A retry after
  -- sellout or after receipt must not start another shipment.
  PERFORM pg_advisory_xact_lock(71303,hashtext(ref));
  SELECT * INTO previous FROM "Transfer" WHERE reference=ref;
  IF FOUND THEN
    IF previous."dispatchedById"<>actor OR previous."fromBranchId"<>home
      OR previous."toBranchId"<>remote OR previous."sourceId"<>source_depot
      OR previous."destinationId"<>dest_depot OR requested IS DISTINCT FROM (
        SELECT jsonb_agg(jsonb_build_array("productId",quantity) ORDER BY "productId")
        FROM "TransferLine" WHERE "transferId"=previous.id)
    THEN RETURN '{"error":"TRANSFER_CONFLICT"}'; END IF;
    RETURN jsonb_build_object('created',false,'transfer',transfer_details(previous.id));
  END IF;
  PERFORM id FROM "Branch" WHERE id IN (home,remote) AND "archivedAt" IS NULL ORDER BY id FOR SHARE;
  GET DIAGNOSTICS matched = ROW_COUNT;
  IF matched<>2 THEN RETURN '{"error":"ROUTE_NOT_FOUND"}'; END IF;
  PERFORM id FROM "Warehouse" WHERE "archivedAt" IS NULL
    AND ((id=source_depot AND "branchId"=home) OR (id=dest_depot AND "branchId"=remote))
    ORDER BY id FOR SHARE;
  GET DIAGNOSTICS matched = ROW_COUNT;
  IF matched<>2 THEN RETURN '{"error":"ROUTE_NOT_FOUND"}'; END IF;
  -- Match checkout's lock order. Only sellable units in this specific source
  -- warehouse count. Validate every line before changing any balance.
  FOR line IN SELECT * FROM jsonb_to_recordset(items) i("productId" int,quantity int) ORDER BY i."productId"
  LOOP
    PERFORM id FROM "Product" WHERE id=line."productId" AND active FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"PRODUCT_NOT_FOUND"}'; END IF;
    SELECT available INTO units FROM "Stock" WHERE "warehouseId"=source_depot
      AND "productId"=line."productId" FOR UPDATE;
    IF NOT FOUND OR units<line.quantity THEN RETURN '{"error":"INSUFFICIENT_STOCK"}'; END IF;
  END LOOP;
  INSERT INTO "Transfer" (reference,"fromBranchId","toBranchId","sourceId","destinationId","dispatchedById")
  VALUES (ref,home,remote,source_depot,dest_depot,actor) RETURNING id INTO target;
  INSERT INTO "TransferLine" ("transferId","productId",sku,"productName",quantity)
    SELECT target,p.id,p.sku,p.name,i.quantity FROM jsonb_to_recordset(items) i("productId" int,quantity int)
    JOIN "Product" p ON p.id=i."productId" ORDER BY p.id;
  UPDATE "Stock" s SET available=s.available-l.quantity FROM "TransferLine" l
    WHERE l."transferId"=target AND s."warehouseId"=source_depot AND s."productId"=l."productId";
  INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","transferLineId")
    SELECT 'dispatch:'||id,source_depot,"productId",'DISPATCH',-quantity,'SELLABLE',actor,id
    FROM "TransferLine" WHERE "transferId"=target;
  RETURN jsonb_build_object('created',true,'transfer',log_transfer(target,actor,'DISPATCH'));
END;
$$;

CREATE FUNCTION receive_transfer(actor int, home int, target int, ref text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  shipment "Transfer"%ROWTYPE;
BEGIN
  IF NOT transfer_actor(actor,home) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  SELECT * INTO shipment FROM "Transfer" WHERE id=target AND "toBranchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"TRANSFER_NOT_FOUND"}'; END IF;
  IF shipment.reference IS DISTINCT FROM ref THEN RETURN '{"error":"TRANSFER_CONFLICT"}'; END IF;
  IF shipment.status='RECEIVED' THEN
    IF shipment."receivedById"<>actor THEN RETURN '{"error":"ALREADY_RECEIVED"}'; END IF;
    RETURN jsonb_build_object('created',false,'transfer',transfer_details(target));
  END IF;
  PERFORM id FROM "Warehouse" WHERE id=shipment."destinationId" AND "branchId"=home
    AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"ROUTE_NOT_FOUND"}'; END IF;
  -- Use the locked shipment, never quantities or warehouse IDs from the receiver.
  INSERT INTO "Stock" AS s ("warehouseId","productId",available)
    SELECT shipment."destinationId","productId",quantity FROM "TransferLine"
    WHERE "transferId"=target ORDER BY "productId"
    ON CONFLICT ("warehouseId","productId") DO UPDATE SET available=s.available+excluded.available;
  INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","transferLineId")
    SELECT 'receipt:'||id,shipment."destinationId","productId",'RECEIPT',quantity,'SELLABLE',actor,id
    FROM "TransferLine" WHERE "transferId"=target;
  UPDATE "Transfer" SET status='RECEIVED',"receivedById"=actor,"receivedAt"=clock_timestamp() WHERE id=target;
  RETURN jsonb_build_object('created',false,'transfer',log_transfer(target,actor,'RECEIPT'));
EXCEPTION WHEN numeric_value_out_of_range THEN
  RETURN '{"error":"STOCK_OUT_OF_RANGE"}';
END;
$$;

COMMIT;
