BEGIN;

ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_id_branchId_key" UNIQUE (id,"branchId");

CREATE TABLE "SupplierPayment" (
  id serial PRIMARY KEY,
  "orderId" integer NOT NULL,
  "branchId" integer NOT NULL,
  reference text NOT NULL UNIQUE CHECK (reference ~ '^[A-Z0-9][A-Z0-9._-]{0,63}$'),
  "amountSyp" numeric(18,2) NOT NULL CHECK ("amountSyp">0),
  "authorizedById" integer NOT NULL REFERENCES "Employee"(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  "authorizedAt" timestamptz(3) NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'AUTHORIZED' CHECK (status IN ('AUTHORIZED','PAID','CANCELLED')),
  "registerId" integer,
  "settledById" integer REFERENCES "Employee"(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  "settledAt" timestamptz(3),
  FOREIGN KEY ("orderId","branchId") REFERENCES "PurchaseOrder"(id,"branchId") ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY ("registerId","branchId") REFERENCES "Register"(id,"branchId") ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK ((status='PAID')=("registerId" IS NOT NULL)
    AND (status='AUTHORIZED')=("settledAt" IS NULL)
    AND (status='AUTHORIZED')=("settledById" IS NULL)
    AND (status<>'PAID' OR "authorizedById"<>"settledById"))
);
CREATE UNIQUE INDEX one_open_supplier_payment ON "SupplierPayment" ("orderId") WHERE status='AUTHORIZED';
CREATE INDEX "SupplierPayment_orderId_idx" ON "SupplierPayment" ("orderId");
CREATE INDEX "SupplierPayment_branchId_settledAt_idx" ON "SupplierPayment" ("branchId","settledAt");
CREATE INDEX "SupplierPayment_registerId_idx" ON "SupplierPayment" ("registerId");

-- Derive the liability from the immutable received lines, including earlier
-- orders. Only a paid voucher reduces it. Never multiply lines by payments.
CREATE VIEW "PurchaseBalance" AS
SELECT p.id,p."branchId",p."supplierId",p.reference,p."supplierName",p."closedAt",
  lines.total AS "totalSyp",paid.amount AS "paidSyp",lines.total-paid.amount AS "dueSyp"
FROM "PurchaseOrder" p
CROSS JOIN LATERAL (SELECT sum(quantity*"unitCostSyp") AS total FROM "PurchaseLine" WHERE "orderId"=p.id) lines
CROSS JOIN LATERAL (SELECT coalesce(sum("amountSyp"),0.00) AS amount FROM "SupplierPayment"
  WHERE "orderId"=p.id AND status='PAID') paid
WHERE p.status='RECEIVED';

CREATE OR REPLACE VIEW "RegisterBalance" AS
SELECT r.id, r."branchId", r.name, r."openingSyp",
  r."openingSyp" + coalesce((
    SELECT sum(l.quantity*l."unitPriceSyp"-l."discountSyp")
    FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id WHERE s."registerId"=r.id
  ),0) - coalesce((
    SELECT sum(l."refundSyp") FROM "Refund" f
    JOIN "ReturnLine" l ON l."returnId"=f."returnId" WHERE f."registerId"=r.id
  ),0) - coalesce((
    SELECT sum(e."amountSyp") FROM "CashExpense" e WHERE e."registerId"=r.id
  ),0) - coalesce((
    SELECT sum(s."amountSyp") FROM "SupplierPayment" s WHERE s."registerId"=r.id AND s.status='PAID'
  ),0) AS "balanceSyp"
FROM "Register" r;

CREATE FUNCTION log_supplier_payment(target int, actor int) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v "SupplierPayment"%ROWTYPE;
BEGIN
  SELECT * INTO STRICT v FROM "SupplierPayment" WHERE id=target;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    VALUES (v."branchId",actor,v.status,'SupplierPayment',v.id,
      jsonb_strip_nulls(jsonb_build_object('reference',v.reference,'registerId',v."registerId",
        'paymentSyp',v."amountSyp"::text)));
  RETURN jsonb_build_object('id',v.id,'reference',v.reference,'status',v.status,'replay',false);
END;
$$;

CREATE FUNCTION authorize_supplier_payment(actor int, home int, target int, ref text, amount numeric)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v "SupplierPayment"%ROWTYPE;
  due numeric;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF amount IS NULL OR amount<=0 OR amount>9999999999999999.99 OR amount<>round(amount,2)
    THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  PERFORM pg_advisory_xact_lock(71306,hashtext(ref));
  SELECT * INTO v FROM "SupplierPayment" WHERE reference=ref;
  IF FOUND THEN
    IF (v."branchId",v."orderId",v."authorizedById",v."amountSyp") IS DISTINCT FROM (home,target,actor,amount)
      THEN RETURN '{"error":"PAYMENT_CONFLICT"}'; END IF;
    RETURN jsonb_build_object('id',v.id,'reference',v.reference,'status',v.status,'replay',true);
  END IF;
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  PERFORM id FROM "PurchaseOrder" WHERE id=target AND "branchId"=home AND status='RECEIVED' FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"PAYABLE_NOT_FOUND"}'; END IF;
  IF EXISTS (SELECT FROM "SupplierPayment" WHERE "orderId"=target AND status='AUTHORIZED')
    THEN RETURN '{"error":"VOUCHER_PENDING"}'; END IF;
  SELECT "dueSyp" INTO STRICT due FROM "PurchaseBalance" WHERE id=target;
  IF amount>due THEN RETURN '{"error":"EXCEEDS_DUE"}'; END IF;
  INSERT INTO "SupplierPayment" ("orderId","branchId",reference,"amountSyp","authorizedById")
    VALUES (target,home,ref,amount,actor) RETURNING * INTO v;
  RETURN log_supplier_payment(v.id,actor);
END;
$$;

-- Lock the purchase first for every transition. Payment takes the same
-- register lock as closing and expenses, then rechecks the available cash.
CREATE FUNCTION settle_supplier_payment(actor int, home int, target int, ref text, till int, business_day date)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v "SupplierPayment"%ROWTYPE;
  outcome text := CASE WHEN till IS NULL THEN 'CANCELLED' ELSE 'PAID' END;
BEGIN
  IF till IS NULL THEN
    PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
    IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  ELSIF NOT return_actor(actor,home,'ACCOUNTANT') THEN RETURN '{"error":"FORBIDDEN"}';
  END IF;
  PERFORM p.id FROM "PurchaseOrder" p JOIN "SupplierPayment" s ON s."orderId"=p.id
    WHERE s.id=target AND s."branchId"=home AND p.status='RECEIVED' FOR UPDATE OF p;
  IF NOT FOUND THEN RETURN '{"error":"VOUCHER_NOT_FOUND"}'; END IF;
  SELECT * INTO STRICT v FROM "SupplierPayment" WHERE id=target AND "branchId"=home FOR UPDATE;
  IF v.reference IS DISTINCT FROM ref THEN RETURN '{"error":"PAYMENT_CONFLICT"}'; END IF;
  IF v.status<>'AUTHORIZED' THEN
    IF v.status=outcome AND v."settledById"=actor AND v."registerId" IS NOT DISTINCT FROM till THEN
      RETURN jsonb_build_object('id',v.id,'reference',v.reference,'status',v.status,'replay',true);
    END IF;
    RETURN '{"error":"VOUCHER_CLOSED"}';
  END IF;
  IF till IS NOT NULL THEN
    IF v."authorizedById"=actor THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
    PERFORM id FROM "Register" WHERE id=till AND "branchId"=home FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"REGISTER_NOT_FOUND"}'; END IF;
    IF business_day IS DISTINCT FROM cash_day() THEN RETURN '{"error":"DAY_CHANGED"}'; END IF;
    IF register_closed(till) THEN RETURN '{"error":"REGISTER_CLOSED"}'; END IF;
    IF v."amountSyp">(SELECT "balanceSyp" FROM "RegisterBalance" WHERE id=till)
      THEN RETURN '{"error":"INSUFFICIENT_CASH"}'; END IF;
    IF v."amountSyp">(SELECT "dueSyp" FROM "PurchaseBalance" WHERE id=v."orderId")
      THEN RETURN '{"error":"EXCEEDS_DUE"}'; END IF;
  END IF;
  UPDATE "SupplierPayment" SET status=outcome,"registerId"=till,"settledAt"=now(),"settledById"=actor WHERE id=target;
  RETURN log_supplier_payment(target,actor);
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
        OR EXISTS (SELECT FROM "PurchaseBalance" WHERE "branchId"=target AND "dueSyp">0)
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

COMMIT;
