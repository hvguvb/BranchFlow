BEGIN;

ALTER TABLE "AuditEvent" DROP CONSTRAINT "audit_scope";
ALTER TABLE "AuditEvent" ADD CONSTRAINT "audit_scope"
  CHECK (("branchId" IS NULL) = (entity IN ('Category','Supplier','Product')));
CREATE UNIQUE INDEX "Product_normalized_sku" ON "Product" (upper(btrim(sku)));

-- Amounts travel as decimal strings so JavaScript never rounds a stored price.
CREATE FUNCTION product_record(item "Product") RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',item.id, 'sku',item.sku, 'name',item.name,
    'categoryId',item."categoryId", 'active',item.active,
    'priceSyp',item."priceSyp"::text, 'costSyp',item."costSyp"::text,
    'supplierIds',ARRAY(SELECT "supplierId" FROM "ProductSupplier"
                        WHERE "productId"=item.id ORDER BY "supplierId"))
$$;

CREATE FUNCTION save_product(actor integer, target integer, changes jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  item "Product"%ROWTYPE;
  previous jsonb;
  saved jsonb;
  category_id integer;
  suppliers integer[];
  operation text := 'CREATE';
  constraint_name_seen text;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF target IS NOT NULL THEN
    SELECT * INTO item FROM "Product" WHERE id=target FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"PRODUCT_NOT_FOUND"}'; END IF;
    previous := product_record(item);
    IF NOT item.active AND changes->>'active' IS DISTINCT FROM 'true' THEN
      RETURN '{"error":"PRODUCT_ARCHIVED"}';
    END IF;
    operation := CASE WHEN NOT item.active THEN 'RESTORE'
      WHEN changes->>'active'='false' THEN 'ARCHIVE' ELSE 'UPDATE' END;
  END IF;
  category_id := coalesce((changes->>'categoryId')::int, item."categoryId");
  suppliers := ARRAY(SELECT value::int FROM jsonb_array_elements_text(
    coalesce(changes->'supplierIds', previous->'supplierIds', '[]'::jsonb)));
  IF operation='ARCHIVE' THEN
    IF EXISTS (SELECT FROM "Stock" WHERE "productId"=target AND (available>0 OR damaged>0))
      OR EXISTS (SELECT FROM "Adjustment" WHERE "productId"=target AND decision='PENDING')
      OR EXISTS (SELECT FROM "TransferLine" l JOIN "Transfer" t ON t.id=l."transferId"
                 WHERE l."productId"=target AND t.status='IN_TRANSIT')
      OR EXISTS (SELECT FROM "ReturnLine" r JOIN "SaleLine" s ON s.id=r."saleLineId"
                 JOIN "ReturnRequest" q ON q.id=r."returnId"
                 WHERE s."productId"=target AND q.status IN ('REQUESTED','INSPECTED','APPROVED'))
    THEN RETURN '{"error":"PRODUCT_IN_USE"}'; END IF;
  ELSE
    PERFORM id FROM "Category" WHERE id=category_id AND "archivedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"CATEGORY_UNAVAILABLE"}'; END IF;
    PERFORM id FROM "Supplier" WHERE id=ANY(suppliers) AND "archivedAt" IS NULL ORDER BY id FOR SHARE;
    IF (SELECT count(*) FROM "Supplier" WHERE id=ANY(suppliers) AND "archivedAt" IS NULL)
        <> cardinality(suppliers) THEN RETURN '{"error":"SUPPLIER_UNAVAILABLE"}'; END IF;
  END IF;
  IF target IS NULL THEN
    INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp")
    VALUES (upper(btrim(changes->>'sku')), changes->>'name', category_id,
            (changes->>'priceSyp')::numeric, (changes->>'costSyp')::numeric)
    RETURNING * INTO item;
  ELSE
    UPDATE "Product" SET sku=coalesce(upper(btrim(changes->>'sku')),sku),
      name=coalesce(changes->>'name',name), "categoryId"=category_id,
      "priceSyp"=coalesce((changes->>'priceSyp')::numeric,"priceSyp"),
      "costSyp"=coalesce((changes->>'costSyp')::numeric,"costSyp"),
      active=(operation <> 'ARCHIVE')
    WHERE id=target RETURNING * INTO item;
  END IF;
  IF changes ? 'supplierIds' THEN
    DELETE FROM "ProductSupplier" WHERE "productId"=item.id AND NOT ("supplierId"=ANY(suppliers));
    INSERT INTO "ProductSupplier" ("productId","supplierId")
      SELECT item.id, unnest(suppliers) ON CONFLICT ("productId","supplierId") DO NOTHING;
  END IF;
  saved := product_record(item);
  INSERT INTO "AuditEvent" ("actorId",action,entity,"entityId",details)
  VALUES (actor,operation,'Product',item.id,jsonb_build_object(
    'before',previous - 'costSyp','after',saved - 'costSyp','costChanged',changes ? 'costSyp'));
  RETURN saved;
EXCEPTION WHEN unique_violation THEN
  GET STACKED DIAGNOSTICS constraint_name_seen = CONSTRAINT_NAME;
  IF constraint_name_seen NOT IN ('Product_sku_key','Product_normalized_sku') THEN RAISE; END IF;
  RETURN '{"error":"SKU_EXISTS"}';
END;
$$;

-- Lock the active branch, warehouse and product before any change to a balance.
CREATE FUNCTION lock_stock_context(home integer, depot integer, product_id integer)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM id FROM "Warehouse" WHERE id=depot AND "branchId"=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM id FROM "Product" WHERE id=product_id AND active FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION configure_stock(actor integer, home integer, depot integer, product_id integer,
                                opening integer, threshold integer)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  balance "Stock"%ROWTYPE;
  previous jsonb;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF NOT lock_stock_context(home,depot,product_id) THEN RETURN '{"error":"STOCK_CONTEXT_NOT_FOUND"}'; END IF;
  IF opening IS NOT NULL THEN
    INSERT INTO "Stock" ("warehouseId","productId",available,"lowThreshold")
    VALUES (depot,product_id,opening,threshold) ON CONFLICT ("warehouseId","productId") DO NOTHING
    RETURNING * INTO balance;
    IF NOT FOUND THEN RETURN '{"error":"STOCK_EXISTS"}'; END IF;
    IF opening > 0 THEN
      INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId")
      VALUES ('opening:' || balance.id,depot,product_id,'OPENING',opening,'SELLABLE',actor);
    END IF;
  ELSE
    SELECT to_jsonb(s) INTO previous FROM "Stock" s
      WHERE "warehouseId"=depot AND "productId"=product_id FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"STOCK_NOT_FOUND"}'; END IF;
    UPDATE "Stock" SET "lowThreshold"=threshold WHERE "warehouseId"=depot AND "productId"=product_id
    RETURNING * INTO balance;
  END IF;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (home,actor,CASE WHEN opening IS NULL THEN 'THRESHOLD' ELSE 'OPENING' END,
    'Stock',balance.id,jsonb_build_object('before',previous,'after',to_jsonb(balance)));
  RETURN to_jsonb(balance) || jsonb_build_object('lowStock',balance.available <= balance."lowThreshold");
END;
$$;

CREATE FUNCTION request_adjustment(actor integer, home integer, depot integer, product_id integer,
                                   physical integer, explanation text, acting_as "Role", expected integer)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  current_count integer;
  entry "Adjustment"%ROWTYPE;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active AND "branchId"=home FOR SHARE;
  IF NOT FOUND OR acting_as NOT IN ('WAREHOUSE_MANAGER','BRANCH_MANAGER')
     OR NOT EXISTS (SELECT FROM "EmployeeRole" WHERE "employeeId"=actor AND role=acting_as)
  THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF NOT lock_stock_context(home,depot,product_id) THEN RETURN '{"error":"STOCK_CONTEXT_NOT_FOUND"}'; END IF;
  SELECT available INTO current_count FROM "Stock"
    WHERE "warehouseId"=depot AND "productId"=product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"STOCK_NOT_FOUND"}'; END IF;
  IF expected IS NOT NULL AND expected <> current_count THEN RETURN '{"error":"STALE_COUNT"}'; END IF;
  IF current_count=physical THEN RETURN '{"error":"UNCHANGED_COUNT"}'; END IF;
  IF EXISTS (SELECT FROM "Adjustment" WHERE "warehouseId"=depot AND "productId"=product_id AND decision='PENDING')
    THEN RETURN '{"error":"COUNT_PENDING"}'; END IF;
  INSERT INTO "Adjustment" ("warehouseId","productId",recorded,counted,reason,"requestedAs","requestedById")
  VALUES (depot,product_id,current_count,physical,explanation,acting_as,actor) RETURNING * INTO entry;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (home,actor,'REQUEST','Adjustment',entry.id,to_jsonb(entry));
  RETURN to_jsonb(entry);
END;
$$;

CREATE FUNCTION decide_adjustment(actor integer, home integer, target integer, outcome "Decision")
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  entry "Adjustment"%ROWTYPE;
  difference integer;
  before_count integer;
  after_count bigint;
  assigned integer;
BEGIN
  SELECT "branchId" INTO assigned FROM "Employee" WHERE id=actor AND active FOR SHARE;
  IF NOT FOUND OR outcome NOT IN ('APPROVED','REJECTED') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  SELECT a.* INTO entry FROM "Adjustment" a JOIN "Warehouse" w ON w.id=a."warehouseId"
    WHERE a.id=target AND w."branchId"=home FOR UPDATE OF a;
  IF NOT FOUND THEN RETURN '{"error":"ADJUSTMENT_NOT_FOUND"}'; END IF;
  IF entry."requestedById"=actor THEN RETURN '{"error":"SELF_APPROVAL"}'; END IF;
  IF entry."requestedAs"='BRANCH_MANAGER' THEN
    IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  ELSIF assigned<>home OR NOT EXISTS (
      SELECT FROM "EmployeeRole" WHERE "employeeId"=actor AND role='BRANCH_MANAGER'
    ) THEN RETURN '{"error":"FORBIDDEN"}';
  END IF;
  IF entry.decision<>'PENDING' THEN RETURN '{"error":"ALREADY_REVIEWED"}'; END IF;
  IF NOT lock_stock_context(home,entry."warehouseId",entry."productId")
    THEN RETURN '{"error":"STOCK_CONTEXT_NOT_FOUND"}'; END IF;
  SELECT available INTO STRICT before_count FROM "Stock"
    WHERE "warehouseId"=entry."warehouseId" AND "productId"=entry."productId" FOR UPDATE;
  after_count := before_count;
  IF outcome='APPROVED' THEN
    difference := entry.counted - entry.recorded;
    after_count := before_count::bigint + difference;
    IF after_count NOT BETWEEN 0 AND 2147483647 THEN RETURN '{"error":"STOCK_OUT_OF_RANGE"}'; END IF;
    UPDATE "Stock" SET available=after_count
      WHERE "warehouseId"=entry."warehouseId" AND "productId"=entry."productId";
    INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","adjustmentId")
    VALUES ('adjustment:' || entry.id,entry."warehouseId",entry."productId",'ADJUSTMENT',
            difference,'SELLABLE',actor,entry.id);
  END IF;
  UPDATE "Adjustment" SET decision=outcome,"reviewedById"=actor,"reviewedAt"=now()
    WHERE id=target RETURNING * INTO entry;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (home,actor,outcome::text,'Adjustment',target,
    to_jsonb(entry) || jsonb_build_object('before',before_count,'after',after_count));
  RETURN to_jsonb(entry) || jsonb_build_object('available',after_count);
END;
$$;

COMMIT;
