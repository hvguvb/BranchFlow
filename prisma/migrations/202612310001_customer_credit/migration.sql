BEGIN;

CREATE TABLE "Customer" (
  id serial PRIMARY KEY,
  "branchId" int NOT NULL REFERENCES "Branch"(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  phone text NOT NULL CHECK (phone ~ '^[+][1-9][0-9]{7,14}$'),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (id,"branchId"), UNIQUE ("branchId",phone)
);
ALTER TABLE "Sale" ADD COLUMN "customerId" int, ADD COLUMN "customerName" text,
  ADD COLUMN "depositSyp" numeric(18,2),
  ADD UNIQUE (id,"branchId"),
  ADD FOREIGN KEY ("customerId","branchId") REFERENCES "Customer"(id,"branchId") ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CHECK (("customerId" IS NULL AND "depositSyp" IS NULL AND "customerName" IS NULL)
    OR ("customerId" IS NOT NULL AND "depositSyp" IS NOT NULL AND "depositSyp">=0 AND "customerName" IS NOT NULL));
CREATE INDEX "Sale_customerId_idx" ON "Sale" ("customerId");
ALTER TABLE "Refund" ADD COLUMN "offsetSyp" numeric(32,2) NOT NULL DEFAULT 0 CHECK ("offsetSyp">=0);

CREATE TABLE "Collection" (
  id serial PRIMARY KEY,
  "branchId" int NOT NULL,
  "saleId" int NOT NULL,
  "registerId" int NOT NULL,
  "actorId" int NOT NULL REFERENCES "Employee"(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  reference text NOT NULL UNIQUE,
  "amountSyp" numeric(18,2) NOT NULL CHECK ("amountSyp">0),
  "paidAt" timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY ("saleId","branchId") REFERENCES "Sale"(id,"branchId") ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY ("registerId","branchId") REFERENCES "Register"(id,"branchId") ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX "Collection_saleId_idx" ON "Collection" ("saleId");
CREATE INDEX "Collection_registerId_idx" ON "Collection" ("registerId");
CREATE INDEX "Collection_branchId_paidAt_idx" ON "Collection" ("branchId","paidAt");
CREATE TRIGGER open_collection_register BEFORE INSERT ON "Collection"
  FOR EACH ROW EXECUTE FUNCTION guard_cash_posting();

-- Count only the part of a completed return that extinguished debt.
CREATE VIEW "Receivable" AS
SELECT s.id,s."branchId",s."customerId",s."invoiceNo",s."soldAt",s."depositSyp",
  l.total AS "totalSyp",p.paid AS "collectedSyp",f.amount AS "offsetSyp",
  l.total-s."depositSyp"-p.paid-f.amount AS "dueSyp"
FROM "Sale" s
CROSS JOIN LATERAL (SELECT sum(quantity*"unitPriceSyp"-"discountSyp") total FROM "SaleLine" WHERE "saleId"=s.id) l
CROSS JOIN LATERAL (SELECT coalesce(sum("amountSyp"),0.00) paid FROM "Collection" WHERE "saleId"=s.id) p
CROSS JOIN LATERAL (SELECT coalesce(sum(r."offsetSyp"),0.00) amount FROM "Refund" r
  JOIN "ReturnRequest" q ON q.id=r."returnId" WHERE q."saleId"=s.id) f
WHERE s."customerId" IS NOT NULL;

-- The cash book and the register use the same amounts. Sales reports still
-- recognize the entire invoice, never the subsequent collection as a new sale.
CREATE VIEW "CustomerCash" AS
SELECT s."branchId",s."registerId",s."soldAt" AS stamp,s."invoiceNo" AS ref,
  coalesce(s."depositSyp",sum(l.quantity*l."unitPriceSyp"-l."discountSyp")) AS incoming,
  0::numeric AS outgoing, false AS collection
FROM "Sale" s JOIN "SaleLine" l ON l."saleId"=s.id
WHERE s."depositSyp" IS DISTINCT FROM 0 GROUP BY s.id
UNION ALL
SELECT "branchId","registerId","paidAt",reference,"amountSyp",0::numeric,true FROM "Collection"
UNION ALL
SELECT f."branchId",f."registerId",f."paidAt",f."paymentRef",0::numeric,sum(l."refundSyp")-f."offsetSyp",false
FROM "Refund" f JOIN "ReturnLine" l ON l."returnId"=f."returnId" GROUP BY f.id
HAVING f."offsetSyp"=0 OR sum(l."refundSyp")>f."offsetSyp";

CREATE OR REPLACE VIEW "RegisterBalance" AS
SELECT r.id,r."branchId",r.name,r."openingSyp",
  r."openingSyp"+coalesce((SELECT sum(incoming-outgoing) FROM "CustomerCash" WHERE "registerId"=r.id),0)
    -coalesce((SELECT sum("amountSyp") FROM "CashExpense" WHERE "registerId"=r.id),0)
    -coalesce((SELECT sum("amountSyp") FROM "SupplierPayment" WHERE "registerId"=r.id AND status='PAID'),0)
  AS "balanceSyp"
FROM "Register" r;

CREATE FUNCTION save_customer(actor int, home int, target int, label text, mobile text, enabled boolean)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE saved "Customer"%ROWTYPE;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
  IF NOT is_active_operations(actor) AND NOT return_actor(actor,home,'ACCOUNTANT')
    THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  PERFORM id FROM "Branch" WHERE id=home AND "archivedAt" IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  IF target IS NULL THEN
    INSERT INTO "Customer" ("branchId",name,phone) VALUES (home,label,mobile) RETURNING * INTO saved;
  ELSE
    UPDATE "Customer" SET name=label,phone=mobile,active=enabled WHERE id=target AND "branchId"=home RETURNING * INTO saved;
    IF NOT FOUND THEN RETURN '{"error":"CUSTOMER_NOT_FOUND"}'; END IF;
  END IF;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    VALUES (home,actor,CASE WHEN target IS NULL THEN 'CREATE' ELSE 'UPDATE' END,'Customer',saved.id,
      jsonb_build_object('after',jsonb_build_object('name',saved.name,'active',saved.active)));
  RETURN to_jsonb(saved);
EXCEPTION WHEN unique_violation THEN RETURN '{"error":"PHONE_EXISTS"}';
END;
$$;

ALTER FUNCTION invoice_details(int) RENAME TO invoice_lines;
CREATE FUNCTION invoice_details(target int) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT invoice_lines(target) || CASE WHEN s."customerId" IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('customerId',s."customerId",'customerName',s."customerName",'depositSyp',s."depositSyp"::text)
    END FROM "Sale" s WHERE s.id=target
$$;

-- Same invoice lock as post_sale. A retry may not switch tender, customer
-- or deposit, even after the customer was renamed or deactivated.
CREATE FUNCTION sell_invoice(actor int, home int, depot int, till int, ref text, items jsonb, client int, deposit numeric)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  old_sale "Sale"%ROWTYPE;
  label text;
  result jsonb;
  target int;
BEGIN
  PERFORM pg_advisory_xact_lock(71301,hashtext(ref));
  SELECT * INTO old_sale FROM "Sale" WHERE "invoiceNo"=ref;
  IF FOUND THEN
    IF (old_sale."customerId",old_sale."depositSyp") IS DISTINCT FROM (client,deposit)
      THEN RETURN '{"error":"INVOICE_CONFLICT"}'; END IF;
  ELSIF client IS NOT NULL THEN
    IF deposit IS NULL OR deposit<0 OR deposit>9999999999999999.99 OR deposit<>round(deposit,2)
      THEN RETURN '{"error":"INVALID_DEPOSIT"}'; END IF;
    SELECT name INTO label FROM "Customer" WHERE id=client AND "branchId"=home AND active FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"CUSTOMER_NOT_FOUND"}'; END IF;
  ELSIF deposit IS NOT NULL THEN RETURN '{"error":"INVALID_DEPOSIT"}';
  END IF;
  result := checkout_sale(actor,home,depot,till,ref,items);
  IF client IS NOT NULL AND result->>'created'='true' THEN
    -- Roll back the entire checkout, including inventory and audit, on invalid tender.
    IF deposit >= (result->'invoice'->>'totalSyp')::numeric THEN
      RAISE EXCEPTION 'Invalid deposit' USING ERRCODE='BF002';
    END IF;
    target := (result->'invoice'->>'id')::int;
    UPDATE "Sale" SET "customerId"=client,"customerName"=label,"depositSyp"=deposit WHERE id=target;
    result := jsonb_set(result,'{invoice}',invoice_details(target));
    UPDATE "AuditEvent" SET details=details || jsonb_build_object('customerId',client,'depositSyp',deposit::text)
      WHERE entity='Sale' AND "entityId"=target AND action='CREATE';
  END IF;
  RETURN result;
EXCEPTION WHEN SQLSTATE 'BF002' THEN RETURN '{"error":"INVALID_DEPOSIT"}';
END;
$$;

CREATE FUNCTION collect_invoice(actor int, home int, target int, till int, ref text, amount numeric, business_day date)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  saved "Collection"%ROWTYPE;
  invoice text;
  replay boolean;
BEGIN
  IF NOT return_actor(actor,home,'ACCOUNTANT') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF amount IS NULL OR amount<=0 OR amount>9999999999999999.99 OR amount<>round(amount,2)
    THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  PERFORM pg_advisory_xact_lock(71307,hashtext(ref));
  SELECT * INTO saved FROM "Collection" WHERE reference=ref;
  replay := FOUND;
  IF replay THEN
    IF (saved."branchId",saved."saleId",saved."registerId",saved."actorId",saved."amountSyp")
      IS DISTINCT FROM (home,target,till,actor,amount) THEN RETURN '{"error":"PAYMENT_CONFLICT"}'; END IF;
  ELSE
    SELECT "invoiceNo" INTO invoice FROM "Sale" WHERE id=target AND "branchId"=home AND "customerId" IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"CREDIT_NOT_FOUND"}'; END IF;
    IF amount>(SELECT "dueSyp" FROM "Receivable" WHERE id=target) THEN RETURN '{"error":"COLLECTION_EXCEEDS"}'; END IF;
    PERFORM id FROM "Register" WHERE id=till AND "branchId"=home FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"REGISTER_NOT_FOUND"}'; END IF;
    IF business_day IS DISTINCT FROM cash_day() THEN RETURN '{"error":"DAY_CHANGED"}'; END IF;
    INSERT INTO "Collection" ("branchId","saleId","registerId","actorId",reference,"amountSyp")
      VALUES (home,target,till,actor,ref,amount) RETURNING * INTO saved;
    INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
      VALUES (home,actor,'CREATE','Collection',saved.id,jsonb_build_object('invoiceNo',invoice,'reference',ref,
        'registerId',till,'collectionSyp',saved."amountSyp"::text));
  END IF;
  RETURN jsonb_build_object('id',saved.id,'reference',ref,'amountSyp',saved."amountSyp"::text,'replay',replay);
EXCEPTION WHEN SQLSTATE 'BF001' THEN RETURN '{"error":"REGISTER_CLOSED"}';
END;
$$;

-- Lock the original invoice for both collections and returns, including
-- cross-branch returns. A stale or omitted credit split cannot post cash.
ALTER FUNCTION pay_return(int,int,int,int,text) RENAME TO finalize_return;
CREATE FUNCTION pay_return(actor int, home int, target int, till int, payment text, expected_cash numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  invoice int;
  total numeric;
  reduction numeric;
  result jsonb;
BEGIN
  IF NOT return_actor(actor,home,'ACCOUNTANT') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  SELECT "saleId" INTO invoice FROM "ReturnRequest" WHERE id=target AND "branchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"RETURN_NOT_FOUND"}'; END IF;
  PERFORM id FROM "Sale" WHERE id=invoice AND "customerId" IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN finalize_return(actor,home,target,till,payment); END IF;
  SELECT sum("refundSyp") INTO total FROM "ReturnLine" WHERE "returnId"=target;
  SELECT "offsetSyp" INTO reduction FROM "Refund" WHERE "returnId"=target;
  IF NOT FOUND THEN
    SELECT least(total,"dueSyp") INTO STRICT reduction FROM "Receivable" WHERE id=invoice;
    IF expected_cash IS DISTINCT FROM total-reduction THEN RETURN '{"error":"REFUND_CHANGED"}'; END IF;
  END IF;
  result := finalize_return(actor,home,target,till,payment);
  IF result ? 'error' THEN RETURN result; END IF;
  IF result->>'replay'='false' THEN
    UPDATE "Refund" SET "offsetSyp"=reduction WHERE "returnId"=target;
  END IF;
  RETURN result || jsonb_build_object('offsetSyp',reduction::text,'cashRefundSyp',(total-reduction)::text);
END;
$$;

ALTER FUNCTION manage_branch(int,int,jsonb) RENAME TO apply_branch_change;
CREATE FUNCTION manage_branch(actor int, target int, changes jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF target IS NOT NULL AND changes->>'archived'='true' THEN
    PERFORM id FROM "Employee" WHERE id=actor FOR SHARE;
    IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
    PERFORM id FROM "Branch" WHERE id=target FOR UPDATE;
    IF EXISTS (SELECT FROM "Receivable" WHERE "branchId"=target AND "dueSyp">0)
      THEN RETURN '{"error":"BRANCH_IN_USE"}'; END IF;
  END IF;
  RETURN apply_branch_change(actor,target,changes);
END;
$$;
COMMIT;
