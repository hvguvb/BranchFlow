BEGIN;

-- Each step belongs to a specific local role. Lock the account before reading
-- roles so a move or a role change cannot race an authorized write.
CREATE FUNCTION return_actor(actor int, home int, required_role "Role")
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active AND "branchId"=home FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM "EmployeeRole"
    WHERE "employeeId"=actor AND role=required_role) THEN RETURN false; END IF;
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  RETURN FOUND;
END;
$$;

-- Pending returns reserve their share. After inspection only received units
-- remain reserved. Rejection releases both the quantity and the SYP amount.
CREATE VIEW "ReturnCapacity" AS
SELECT l.id, l."saleId", l.sku, l."productName",
       l.quantity-coalesce(used.units,0) AS remaining,
       l.quantity*l."unitPriceSyp"-l."discountSyp"-coalesce(used.amount,0) AS refundable
FROM "SaleLine" l
LEFT JOIN LATERAL (
  SELECT sum(coalesce(r.received,r.quantity)) AS units, sum(r."refundSyp") AS amount
  FROM "ReturnLine" r JOIN "ReturnRequest" q ON q.id=r."returnId"
  WHERE r."saleLineId"=l.id AND q.status<>'REJECTED'
) used ON true;

-- Allocate integer hundredths with half-up rounding. The final portion gets
-- exactly what remains, even after many partial or rejected returns.
CREATE FUNCTION return_share(amount numeric, units int, total bigint)
RETURNS numeric LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT round(div(amount*200*units+total,2*total)/100,2)
$$;

CREATE FUNCTION audit_return(target int, actor int)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  SELECT scope.id,actor,q.status::text,'ReturnRequest',q.id,
    jsonb_build_object('reference',q.reference,'invoiceNo',s."invoiceNo",'saleId',s.id,
      'sellingBranchId',s."branchId",'receivingBranchId',q."branchId",
      'warehouseId',q."warehouseId",'status',q.status,'refundId',f.id,
      'lines',(SELECT jsonb_agg(jsonb_build_object('saleLineId',r."saleLineId",
         'quantity',r.quantity,'received',r.received,'condition',r.condition,
         'refundSyp',r."refundSyp"::text) ORDER BY r."saleLineId")
         FROM "ReturnLine" r WHERE r."returnId"=q.id))
  FROM "ReturnRequest" q JOIN "Sale" s ON s.id=q."saleId"
  LEFT JOIN "Refund" f ON f."returnId"=q.id
  CROSS JOIN LATERAL (SELECT q."branchId" AS id UNION SELECT s."branchId") scope
  WHERE q.id=target
$$;

CREATE FUNCTION request_return(actor int, home int, depot int, ref text, invoice text, items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  previous "ReturnRequest"%ROWTYPE;
  sale_id int;
  target int;
  requested jsonb;
  matched int;
  amount numeric;
  item record;
BEGIN
  IF NOT return_actor(actor,home,'SALES_STAFF') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  SELECT id INTO sale_id FROM "Sale" WHERE "invoiceNo"=invoice;
  IF NOT FOUND THEN RETURN '{"error":"INVOICE_NOT_FOUND"}'; END IF;
  SELECT jsonb_agg(jsonb_build_array(i."saleLineId",i.quantity) ORDER BY i."saleLineId")
    INTO requested FROM jsonb_to_recordset(items) i("saleLineId" int,quantity int)
    WHERE i.quantity>0 HAVING count(*) BETWEEN 1 AND 100
      AND count(*)=jsonb_array_length(items) AND count(DISTINCT i."saleLineId")=count(*);
  IF requested IS NULL THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  PERFORM pg_advisory_xact_lock(71302,hashtext(ref));
  SELECT * INTO previous FROM "ReturnRequest" WHERE reference=ref;
  IF FOUND THEN
    IF previous."branchId"<>home OR previous."requestedById"<>actor OR previous."warehouseId"<>depot
      OR previous."saleId"<>sale_id OR requested IS DISTINCT FROM (
        SELECT jsonb_agg(jsonb_build_array("saleLineId",quantity) ORDER BY "saleLineId")
        FROM "ReturnLine" WHERE "returnId"=previous.id)
    THEN RETURN '{"error":"RETURN_CONFLICT"}'; END IF;
    RETURN jsonb_build_object('id',previous.id,'reference',ref,'status',previous.status,'replay',true);
  END IF;
  PERFORM id FROM "Warehouse" WHERE id=depot AND "branchId"=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"WAREHOUSE_NOT_FOUND"}'; END IF;
  -- Serialize reservations for the same original lines across all branches.
  PERFORM l.id FROM "SaleLine" l JOIN jsonb_to_recordset(items) i("saleLineId" int)
    ON l.id=i."saleLineId" WHERE l."saleId"=sale_id ORDER BY l.id FOR UPDATE OF l;
  GET DIAGNOSTICS matched = ROW_COUNT;
  IF matched<>jsonb_array_length(items)
    THEN RETURN '{"error":"INVOICE_LINE_NOT_FOUND"}'; END IF;
  FOR item IN SELECT c.*,i.quantity,p.active FROM jsonb_to_recordset(items) i("saleLineId" int,quantity int)
    JOIN "ReturnCapacity" c ON c.id=i."saleLineId" JOIN "SaleLine" l ON l.id=c.id
    JOIN "Product" p ON p.id=l."productId" ORDER BY p.id FOR SHARE OF p
  LOOP
    IF NOT item.active THEN RETURN '{"error":"PRODUCT_ARCHIVED"}'; END IF;
    IF item.quantity>item.remaining THEN RETURN '{"error":"RETURN_QUANTITY_EXCEEDED"}'; END IF;
    amount := return_share(item.refundable,item.quantity,item.remaining);
    IF amount>9999999999999999.99 THEN RETURN '{"error":"REFUND_OUT_OF_RANGE"}'; END IF;
  END LOOP;
  INSERT INTO "ReturnRequest" (reference,"saleId","branchId","warehouseId","requestedById")
  VALUES (ref,sale_id,home,depot,actor) RETURNING id INTO target;
  INSERT INTO "ReturnLine" ("returnId","saleId","saleLineId",quantity,"refundSyp")
    SELECT target,sale_id,c.id,i.quantity,return_share(c.refundable,i.quantity,c.remaining)
    FROM jsonb_to_recordset(items) i("saleLineId" int,quantity int)
    JOIN "ReturnCapacity" c ON c.id=i."saleLineId";
  PERFORM audit_return(target,actor);
  RETURN jsonb_build_object('id',target,'reference',ref,'status','REQUESTED');
END;
$$;

CREATE FUNCTION inspect_return(actor int, home int, target int, items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  request "ReturnRequest"%ROWTYPE;
  submitted jsonb;
BEGIN
  IF NOT return_actor(actor,home,'WAREHOUSE_MANAGER') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  SELECT * INTO request FROM "ReturnRequest" WHERE id=target AND "branchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"RETURN_NOT_FOUND"}'; END IF;
  SELECT jsonb_agg(jsonb_build_array(l."saleLineId",i.received,i.condition) ORDER BY l."saleLineId")
    INTO submitted FROM jsonb_to_recordset(items) i("saleLineId" int,received int,condition text)
    JOIN "ReturnLine" l ON l."returnId"=target AND l."saleLineId"=i."saleLineId"
    WHERE i.received BETWEEN 0 AND l.quantity AND i.condition IN ('SELLABLE','DAMAGED')
    HAVING count(*)=jsonb_array_length(items) AND count(DISTINCT i."saleLineId")=count(*)
      AND count(*)=(SELECT count(*) FROM "ReturnLine" WHERE "returnId"=target);
  IF submitted IS NULL THEN RETURN '{"error":"INVALID_INSPECTION"}'; END IF;
  IF request.status<>'REQUESTED' THEN
    IF request."inspectedById"=actor AND submitted=(
      SELECT jsonb_agg(jsonb_build_array("saleLineId",received,condition) ORDER BY "saleLineId")
      FROM "ReturnLine" WHERE "returnId"=target)
    THEN RETURN jsonb_build_object('id',target,'status',request.status,'replay',true); END IF;
    RETURN '{"error":"RETURN_STATE_CONFLICT"}';
  END IF;
  -- The inspection can release a portion of each reservation.
  PERFORM l.id FROM "SaleLine" l JOIN "ReturnLine" r ON r."saleLineId"=l.id
    WHERE r."returnId"=target ORDER BY l.id FOR UPDATE OF l;
  UPDATE "ReturnLine" r SET received=i.received, condition=i.condition::"ItemCondition",
    "refundSyp"=return_share(r."refundSyp",i.received,r.quantity)
    FROM jsonb_to_recordset(items) i("saleLineId" int,received int,condition text)
    WHERE r."returnId"=target AND r."saleLineId"=i."saleLineId";
  UPDATE "ReturnRequest" SET status='INSPECTED',"inspectedById"=actor,"inspectedAt"=now() WHERE id=target;
  PERFORM audit_return(target,actor);
  RETURN jsonb_build_object('id',target,'status','INSPECTED');
END;
$$;

CREATE FUNCTION review_return(actor int, home int, target int, decision text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  request "ReturnRequest"%ROWTYPE;
BEGIN
  IF NOT return_actor(actor,home,'BRANCH_MANAGER') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF decision NOT IN ('APPROVED','REJECTED') THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  SELECT * INTO request FROM "ReturnRequest" WHERE id=target AND "branchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"RETURN_NOT_FOUND"}'; END IF;
  IF request.status<>'INSPECTED' THEN
    IF request."reviewedById"=actor AND (request.status::text=decision OR
      (decision='APPROVED' AND request.status='REFUNDED'))
    THEN RETURN jsonb_build_object('id',target,'status',request.status,'replay',true); END IF;
    RETURN '{"error":"RETURN_STATE_CONFLICT"}';
  END IF;
  IF decision='APPROVED' AND NOT EXISTS (SELECT FROM "ReturnLine" WHERE "returnId"=target AND received>0)
    THEN RETURN '{"error":"NOTHING_RECEIVED"}'; END IF;
  IF decision='REJECTED' THEN
    PERFORM l.id FROM "SaleLine" l JOIN "ReturnLine" r ON r."saleLineId"=l.id
      WHERE r."returnId"=target ORDER BY l.id FOR UPDATE OF l;
  END IF;
  UPDATE "ReturnRequest" SET status=decision::"ReturnStatus","reviewedById"=actor,"reviewedAt"=now()
    WHERE id=target;
  PERFORM audit_return(target,actor);
  RETURN jsonb_build_object('id',target,'status',decision);
END;
$$;

CREATE FUNCTION pay_return(actor int, home int, target int, till int, payment text)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  request "ReturnRequest"%ROWTYPE;
  paid "Refund"%ROWTYPE;
  total numeric;
  item record;
  replay boolean;
BEGIN
  IF NOT return_actor(actor,home,'ACCOUNTANT') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  SELECT * INTO request FROM "ReturnRequest" WHERE id=target AND "branchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"RETURN_NOT_FOUND"}'; END IF;
  replay := request.status='REFUNDED';
  IF replay THEN
    SELECT * INTO paid FROM "Refund" WHERE "returnId"=target;
    IF NOT FOUND OR paid."issuedById"<>actor OR paid."paymentRef"<>payment OR paid."registerId"<>till
      THEN RETURN '{"error":"PAYMENT_CONFLICT"}'; END IF;
  ELSE
    IF request.status<>'APPROVED' THEN RETURN '{"error":"RETURN_STATE_CONFLICT"}'; END IF;
    PERFORM id FROM "Register" WHERE id=till AND "branchId"=home FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"REGISTER_NOT_FOUND"}'; END IF;
    PERFORM id FROM "Warehouse" WHERE id=request."warehouseId" AND "branchId"=home
      AND "archivedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"WAREHOUSE_NOT_FOUND"}'; END IF;
    INSERT INTO "Refund" ("returnId","branchId","registerId","issuedById","paymentRef")
    VALUES (target,home,till,actor,payment) ON CONFLICT ("paymentRef") DO NOTHING RETURNING * INTO paid;
    IF NOT FOUND THEN RETURN '{"error":"PAYMENT_CONFLICT"}'; END IF;
    -- The receiving warehouse may never have stocked this product. Upsert in
    -- product order, using the same order as checkout. Never post zero movements.
    FOR item IN SELECT r.id,l."productId",r.received,r.condition FROM "ReturnLine" r
      JOIN "SaleLine" l ON l.id=r."saleLineId" WHERE r."returnId"=target AND r.received>0
      ORDER BY l."productId",r.id
    LOOP
      INSERT INTO "Stock" AS b ("warehouseId","productId",available,damaged)
      VALUES (request."warehouseId",item."productId",
        CASE WHEN item.condition='SELLABLE' THEN item.received ELSE 0 END,
        CASE WHEN item.condition='DAMAGED' THEN item.received ELSE 0 END)
      ON CONFLICT ("warehouseId","productId") DO UPDATE SET
        available=b.available+excluded.available, damaged=b.damaged+excluded.damaged;
      INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","returnLineId")
      VALUES ('return:'||item.id,request."warehouseId",item."productId",'RETURN',item.received,item.condition,actor,item.id);
    END LOOP;
    UPDATE "ReturnRequest" SET status='REFUNDED' WHERE id=target;
    PERFORM audit_return(target,actor);
  END IF;
  SELECT sum("refundSyp") INTO total FROM "ReturnLine" WHERE "returnId"=target;
  RETURN jsonb_build_object('id',target,'status','REFUNDED','refundId',paid.id,'paymentRef',payment,
    'registerId',till,'paidAt',paid."paidAt",'refundSyp',total::text,'replay',replay);
EXCEPTION WHEN numeric_value_out_of_range THEN
  -- The exception block rolls back the payment and every earlier movement.
  RETURN '{"error":"STOCK_OUT_OF_RANGE"}';
END;
$$;

COMMIT;
