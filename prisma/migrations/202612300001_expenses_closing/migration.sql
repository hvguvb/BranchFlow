BEGIN;

CREATE TABLE "CashExpense" (
  id serial PRIMARY KEY,
  "branchId" integer NOT NULL,
  "registerId" integer NOT NULL,
  "actorId" integer NOT NULL REFERENCES "Employee"(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  reference text NOT NULL UNIQUE CHECK (reference ~ '^[A-Z0-9][A-Z0-9._-]{0,63}$'),
  category text NOT NULL CHECK (category IN ('RENT','UTILITIES','TRANSPORT','SUPPLIES','MAINTENANCE','OTHER')),
  note text NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 240),
  "amountSyp" numeric(18,2) NOT NULL CHECK ("amountSyp">0),
  "paidAt" timestamptz(3) NOT NULL DEFAULT now(),
  FOREIGN KEY ("registerId","branchId") REFERENCES "Register"(id,"branchId") ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX "CashExpense_branchId_paidAt_idx" ON "CashExpense" ("branchId","paidAt");
CREATE INDEX "CashExpense_registerId_idx" ON "CashExpense" ("registerId");

CREATE TABLE "RegisterClose" (
  id serial PRIMARY KEY,
  "branchId" integer NOT NULL,
  "registerId" integer NOT NULL,
  "actorId" integer NOT NULL REFERENCES "Employee"(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  day date NOT NULL,
  "expectedSyp" numeric(42,2) NOT NULL,
  "countedSyp" numeric(18,2) NOT NULL CHECK ("countedSyp">=0),
  note text NOT NULL CHECK (length(note)<=240 AND ("countedSyp"="expectedSyp" OR trim(note)<>'')),
  "closedAt" timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE ("registerId",day),
  FOREIGN KEY ("registerId","branchId") REFERENCES "Register"(id,"branchId") ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX "RegisterClose_branchId_day_idx" ON "RegisterClose" ("branchId",day);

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
  ),0) AS "balanceSyp"
FROM "Register" r;

CREATE FUNCTION cash_day() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT (now() AT TIME ZONE 'Asia/Damascus')::date
$$;

CREATE FUNCTION register_closed(till integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM "RegisterClose" WHERE "registerId"=till AND day=cash_day())
$$;

-- An exclusive register lock serializes expenses and closing with sales and
-- refunds. Check after taking the lock so an earlier writer is visible.
CREATE FUNCTION post_expense(actor int, home int, till int, ref text, kind text, memo text, amount numeric, business_day date)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  row_data "CashExpense"%ROWTYPE;
  saved jsonb;
BEGIN
  IF NOT return_actor(actor,home,'ACCOUNTANT') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF amount IS NULL OR amount<=0 OR amount>9999999999999999.99 OR amount<>round(amount,2)
    THEN RETURN '{"error":"INVALID_REQUEST"}'; END IF;
  PERFORM pg_advisory_xact_lock(71304,hashtext(ref));
  SELECT * INTO row_data FROM "CashExpense" WHERE reference=ref;
  IF FOUND THEN
    IF (row_data."actorId",row_data."branchId",row_data."registerId",row_data.category,row_data.note,row_data."amountSyp")
      IS DISTINCT FROM (actor,home,till,kind,memo,amount) THEN RETURN '{"error":"EXPENSE_CONFLICT"}'; END IF;
    RETURN jsonb_build_object('id',row_data.id,'reference',ref,'replay',true);
  END IF;
  PERFORM id FROM "Register" WHERE id=till AND "branchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"REGISTER_NOT_FOUND"}'; END IF;
  IF business_day IS DISTINCT FROM cash_day() THEN RETURN '{"error":"DAY_CHANGED"}'; END IF;
  IF register_closed(till) THEN RETURN '{"error":"REGISTER_CLOSED"}'; END IF;
  IF amount>(SELECT "balanceSyp" FROM "RegisterBalance" WHERE id=till)
    THEN RETURN '{"error":"INSUFFICIENT_CASH"}'; END IF;
  INSERT INTO "CashExpense" ("branchId","registerId","actorId",reference,category,note,"amountSyp")
    VALUES (home,till,actor,ref,kind,memo,amount) RETURNING * INTO row_data;
  saved := jsonb_build_object('reference',ref,'registerId',till,'category',kind,'note',memo,
    'amountSyp',row_data."amountSyp"::text);
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    VALUES (home,actor,'EXPENSE','Register',till,saved);
  RETURN jsonb_build_object('id',row_data.id,'reference',ref,'replay',false);
END;
$$;

CREATE FUNCTION record_cash_count(actor int, home int, till int, expected numeric, actual numeric,
                                 memo text, closing boolean, business_day date)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  previous "RegisterClose"%ROWTYPE;
  balance numeric;
  saved jsonb;
BEGIN
  IF NOT return_actor(actor,home,'ACCOUNTANT') THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  PERFORM id FROM "Register" WHERE id=till AND "branchId"=home FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"REGISTER_NOT_FOUND"}'; END IF;
  IF closing THEN
    SELECT * INTO previous FROM "RegisterClose" WHERE "registerId"=till AND day=business_day;
    IF FOUND AND (previous."actorId",previous."expectedSyp",previous."countedSyp",previous.note)
        IS NOT DISTINCT FROM (actor,expected,actual,memo) THEN
      RETURN jsonb_build_object('day',previous.day,'replay',true,
        'expectedSyp',previous."expectedSyp"::text,'countedSyp',previous."countedSyp"::text,
        'differenceSyp',(previous."countedSyp"-previous."expectedSyp")::text,'note',memo);
    END IF;
    IF business_day IS DISTINCT FROM cash_day() THEN RETURN '{"error":"DAY_CHANGED"}'; END IF;
  END IF;
  IF register_closed(till) THEN RETURN '{"error":"REGISTER_CLOSED"}'; END IF;
  SELECT "balanceSyp" INTO balance FROM "RegisterBalance" WHERE id=till;
  IF balance IS DISTINCT FROM expected THEN RETURN '{"error":"CASH_CHANGED"}'; END IF;
  IF balance<>actual AND trim(memo)='' THEN RETURN '{"error":"CASH_NOTE_REQUIRED"}'; END IF;
  saved := jsonb_build_object('expectedSyp',balance::text,'countedSyp',actual::numeric(18,2)::text,
    'differenceSyp',(actual-balance)::text,'note',memo);
  IF closing THEN
    INSERT INTO "RegisterClose" ("branchId","registerId","actorId",day,"expectedSyp","countedSyp",note)
      VALUES (home,till,actor,business_day,balance,actual,memo);
    saved := saved || jsonb_build_object('day',business_day);
  END IF;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    VALUES (home,actor,CASE WHEN closing THEN 'CLOSE' ELSE 'COUNT' END,'Register',till,saved);
  RETURN saved;
END;
$$;

-- Reject only new writes. A replay of an already posted invoice or refund
-- returns its original result, including after the register has closed.
CREATE FUNCTION guard_cash_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM id FROM "Register" WHERE id=NEW."registerId" FOR SHARE;
  IF register_closed(NEW."registerId") THEN
    RAISE EXCEPTION 'Register closed' USING ERRCODE='BF001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER open_sale_register BEFORE INSERT ON "Sale"
  FOR EACH ROW EXECUTE FUNCTION guard_cash_posting();
CREATE TRIGGER open_refund_register BEFORE INSERT ON "Refund"
  FOR EACH ROW EXECUTE FUNCTION guard_cash_posting();
CREATE TRIGGER open_expense_register BEFORE INSERT ON "CashExpense"
  FOR EACH ROW EXECUTE FUNCTION guard_cash_posting();

ALTER FUNCTION checkout_sale(int,int,int,int,text,jsonb) RENAME TO post_sale;
CREATE FUNCTION checkout_sale(actor int, home int, depot int, till int, ref text, items jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  RETURN post_sale(actor,home,depot,till,ref,items);
EXCEPTION WHEN SQLSTATE 'BF001' THEN RETURN '{"error":"REGISTER_CLOSED"}';
END;
$$;

ALTER FUNCTION pay_return(int,int,int,int,text) RENAME TO post_refund;
CREATE FUNCTION pay_return(actor int, home int, target int, till int, payment text)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  RETURN post_refund(actor,home,target,till,payment);
EXCEPTION WHEN SQLSTATE 'BF001' THEN RETURN '{"error":"REGISTER_CLOSED"}';
END;
$$;

COMMIT;
