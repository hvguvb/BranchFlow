BEGIN;

-- A customer's pre-existing debt is not an inventory sale. Store it once,
-- separately from invoices, and collect it through the usual cash book.
CREATE TABLE "OpeningDebt" (
  "customerId" int PRIMARY KEY,
  "branchId" int NOT NULL,
  "amountSyp" numeric(18,2) NOT NULL CHECK ("amountSyp">0),
  "recordedAt" timestamptz(3) NOT NULL DEFAULT now(),
  "actorId" int NOT NULL REFERENCES "Employee"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  UNIQUE ("customerId","branchId"),
  FOREIGN KEY ("customerId","branchId") REFERENCES "Customer"(id,"branchId") ON DELETE RESTRICT ON UPDATE RESTRICT
);

ALTER TABLE "Collection" ALTER COLUMN "saleId" DROP NOT NULL,
  ADD COLUMN "openingCustomerId" int,
  ADD FOREIGN KEY ("openingCustomerId","branchId") REFERENCES "OpeningDebt"("customerId","branchId")
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CHECK (num_nonnulls("saleId","openingCustomerId")=1);
CREATE INDEX "Collection_openingCustomerId_idx" ON "Collection" ("openingCustomerId");

CREATE VIEW "OpeningBalance" AS
SELECT d.*, p.paid AS "collectedSyp", d."amountSyp"-p.paid AS "dueSyp"
FROM "OpeningDebt" d CROSS JOIN LATERAL (
  SELECT coalesce(sum("amountSyp"),0.00) paid FROM "Collection" WHERE "openingCustomerId"=d."customerId"
) p;

CREATE FUNCTION save_customer_account(actor int, home int, target int, label text, mobile text, enabled boolean, opening numeric)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  saved jsonb;
  client int;
BEGIN
  IF opening IS NULL OR opening<0 OR opening>9999999999999999.99 OR opening<>round(opening,2)
    THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  saved := save_customer(actor,home,target,label,mobile,enabled);
  IF saved ? 'error' OR opening=0 THEN RETURN saved; END IF;
  client := (saved->>'id')::int;
  INSERT INTO "OpeningDebt" ("customerId","branchId","actorId","amountSyp") VALUES (client,home,actor,opening);
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    VALUES (home,actor,'CREATE','OpeningDebt',client,jsonb_build_object('customerId',client,'openingDebtSyp',opening::text));
  RETURN saved || jsonb_build_object('openingDebtSyp',opening::text);
EXCEPTION WHEN unique_violation THEN
  -- A concurrent edit may have recorded this balance first. Undo the
  -- profile change and its audit entry as well as the attempted posting.
  RETURN '{"error":"OPENING_EXISTS"}';
END;
$$;

CREATE FUNCTION collect_debt(actor int, home int, target int, opening_customer int, till int, ref text, amount numeric, business_day date)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  saved "Collection"%ROWTYPE;
  invoice text;
  due numeric;
  replay boolean;
BEGIN
  IF NOT return_actor(actor,home,'ACCOUNTANT') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF num_nonnulls(target,opening_customer)<>1 OR amount IS NULL OR amount<=0 OR amount>9999999999999999.99 OR amount<>round(amount,2)
    THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  PERFORM pg_advisory_xact_lock(71307,hashtext(ref));
  SELECT * INTO saved FROM "Collection" WHERE reference=ref;
  replay := FOUND;
  IF replay THEN
    IF (saved."branchId",saved."saleId",saved."openingCustomerId",saved."registerId",saved."actorId",saved."amountSyp")
      IS DISTINCT FROM (home,target,opening_customer,till,actor,amount) THEN RETURN '{"error":"PAYMENT_CONFLICT"}'; END IF;
  ELSE
    IF target IS NOT NULL THEN
      SELECT "invoiceNo" INTO invoice FROM "Sale" WHERE id=target AND "branchId"=home AND "customerId" IS NOT NULL FOR UPDATE;
      IF NOT FOUND THEN RETURN '{"error":"CREDIT_NOT_FOUND"}'; END IF;
      SELECT "dueSyp" INTO STRICT due FROM "Receivable" WHERE id=target;
    ELSE
      PERFORM "customerId" FROM "OpeningDebt" WHERE "customerId"=opening_customer AND "branchId"=home FOR UPDATE;
      IF NOT FOUND THEN RETURN '{"error":"OPENING_NOT_FOUND"}'; END IF;
      SELECT "dueSyp" INTO STRICT due FROM "OpeningBalance" WHERE "customerId"=opening_customer;
    END IF;
    IF amount>due THEN RETURN '{"error":"COLLECTION_EXCEEDS"}'; END IF;
    PERFORM id FROM "Register" WHERE id=till AND "branchId"=home FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"REGISTER_NOT_FOUND"}'; END IF;
    IF business_day IS DISTINCT FROM cash_day() THEN RETURN '{"error":"DAY_CHANGED"}'; END IF;
    INSERT INTO "Collection" ("branchId","saleId","openingCustomerId","registerId","actorId",reference,"amountSyp")
      VALUES (home,target,opening_customer,till,actor,ref,amount) RETURNING * INTO saved;
    INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
      VALUES (home,actor,'CREATE','Collection',saved.id,jsonb_strip_nulls(jsonb_build_object('invoiceNo',invoice,'customerId',opening_customer,'reference',ref,
        'registerId',till,'collectionSyp',saved."amountSyp"::text)));
  END IF;
  RETURN jsonb_build_object('id',saved.id,'reference',ref,'amountSyp',saved."amountSyp"::text,'replay',replay);
EXCEPTION WHEN SQLSTATE 'BF001' THEN RETURN '{"error":"REGISTER_CLOSED"}';
END;
$$;

CREATE OR REPLACE FUNCTION collect_invoice(actor int, home int, target int, till int, ref text, amount numeric, business_day date)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT collect_debt(actor,home,target,NULL,till,ref,amount,business_day)
$$;

CREATE OR REPLACE FUNCTION manage_branch(actor int, target int, changes jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF target IS NOT NULL AND changes->>'archived'='true' THEN
    PERFORM id FROM "Employee" WHERE id=actor FOR SHARE;
    IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
    PERFORM id FROM "Branch" WHERE id=target FOR UPDATE;
    IF EXISTS (SELECT FROM "Receivable" WHERE "branchId"=target AND "dueSyp">0)
      OR EXISTS (SELECT FROM "OpeningBalance" WHERE "branchId"=target AND "dueSyp">0)
      THEN RETURN '{"error":"BRANCH_IN_USE"}'; END IF;
  END IF;
  RETURN apply_branch_change(actor,target,changes);
END;
$$;
COMMIT;
