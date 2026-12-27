BEGIN;

-- Check the exact constraint so an unrelated failure cannot satisfy a test.
CREATE FUNCTION pg_temp.expect_failure(statement text, expected text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  actual text;
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'Expected % to reject %', expected, statement;
EXCEPTION
  WHEN integrity_constraint_violation THEN
    GET STACKED DIAGNOSTICS actual = CONSTRAINT_NAME;
    IF actual IS DISTINCT FROM expected THEN RAISE; END IF;
END;
$$;

INSERT INTO "Branch" (code, name) VALUES ('DAM', 'دمشق'), ('ALP', 'حلب');
INSERT INTO "Warehouse" ("branchId", name) VALUES (1,'Main'), (2,'Main');
INSERT INTO "Register" ("branchId", name) VALUES (1,'Till'), (2,'Till');
INSERT INTO "Employee" ("branchId", email, name, "passwordHash")
SELECT CASE WHEN n <= 2 THEN 1 ELSE 2 END, n || '@example.test', 'Employee ' || n, 'test-only'
FROM generate_series(1,6) n;
INSERT INTO "EmployeeRole" ("employeeId", role) VALUES
  (1,'SALES_STAFF'), (2,'OPERATIONS_MANAGER'), (3,'SALES_STAFF'),
  (4,'WAREHOUSE_MANAGER'), (5,'BRANCH_MANAGER'), (6,'ACCOUNTANT');
INSERT INTO "Category" (name) VALUES ('Test');
INSERT INTO "Product" (sku, name, "categoryId", "priceSyp", "costSyp")
VALUES ('A','A',1,9000,5000), ('B','B',1,1000,600);
INSERT INTO "Stock" ("warehouseId","productId",available) VALUES (1,1,100),(2,1,100),(2,2,0);

SELECT pg_temp.expect_failure($q$UPDATE "Stock" SET available = -1$q$, 'stock_nonnegative');
INSERT INTO "Adjustment" ("warehouseId","productId",recorded,counted,reason,"requestedAs","requestedById")
VALUES (2,1,100,95,'Recount','WAREHOUSE_MANAGER',4);
SELECT pg_temp.expect_failure($q$UPDATE "Adjustment" SET reason = ' '$q$, 'documented_count');
SELECT pg_temp.expect_failure($q$UPDATE "Adjustment" SET decision='APPROVED', "reviewedById"=4, "reviewedAt"=now()$q$, 'independent_review');
UPDATE "Adjustment" SET decision='APPROVED', "reviewedById"=5, "reviewedAt"=now();
INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","adjustmentId")
VALUES ('count',2,1,'ADJUSTMENT',-5,'SELLABLE',5,1);
SELECT pg_temp.expect_failure($q$
  INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","adjustmentId")
  VALUES ('retry',2,1,'ADJUSTMENT',-5,'SELLABLE',5,1)
$q$, 'StockMovement_adjustmentId_key');

INSERT INTO "Transfer" (reference,"fromBranchId","toBranchId","sourceId","destinationId","dispatchedById")
VALUES ('T',1,2,1,2,1);
SELECT pg_temp.expect_failure($q$UPDATE "Transfer" SET "toBranchId"=1, "destinationId"=1$q$, 'different_branches');
SELECT pg_temp.expect_failure($q$UPDATE "Transfer" SET status='RECEIVED'$q$, 'receipt_state');
INSERT INTO "TransferLine" ("transferId","productId",sku,"productName",quantity) VALUES (1,1,'A','A',5);
INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","transferLineId")
VALUES ('send',1,1,'DISPATCH',-5,'SELLABLE',1,1);
UPDATE "Transfer" SET status='RECEIVED', "receivedAt"=now(), "receivedById"=4;
INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","transferLineId")
VALUES ('receive',2,1,'RECEIPT',5,'SELLABLE',4,1);
SELECT pg_temp.expect_failure($q$
  INSERT INTO "StockMovement" ("eventKey","warehouseId","productId",kind,delta,condition,"actorId","transferLineId")
  VALUES ('again',2,1,'RECEIPT',5,'SELLABLE',4,1)
$q$, 'StockMovement_transferLineId_kind_key');

INSERT INTO "Sale" ("invoiceNo","branchId","warehouseId","registerId","soldById")
VALUES ('INV1',1,1,1,1), ('INV2',1,1,1,1);
SELECT pg_temp.expect_failure($q$UPDATE "Sale" SET "registerId"=2$q$, 'Sale_registerId_branchId_fkey');
INSERT INTO "SaleLine" ("saleId","productId",sku,"productName",quantity,"unitPriceSyp","unitCostSyp","discountSyp","grantedById")
VALUES (1,1,'A','A',1,9000,5000,500,2), (2,2,'B','B',1,1000,600,0,NULL);
SELECT pg_temp.expect_failure($q$UPDATE "SaleLine" SET "grantedById"=NULL WHERE id=1$q$, 'discount_actor');

-- Aleppo receives an item sold in Damascus.
INSERT INTO "ReturnRequest" (reference,"saleId","branchId","warehouseId","requestedById")
VALUES ('R1',2,2,2,3);
INSERT INTO "ReturnLine" ("returnId","saleId","saleLineId",quantity,"refundSyp") VALUES (1,2,2,1,1000);
SELECT pg_temp.expect_failure($q$UPDATE "ReturnLine" SET "saleLineId"=1$q$, 'ReturnLine_saleLineId_saleId_fkey');
UPDATE "ReturnLine" SET received=1, condition='SELLABLE';
UPDATE "ReturnRequest" SET status='INSPECTED', "inspectedById"=4, "inspectedAt"=now();
UPDATE "ReturnRequest" SET status='APPROVED', "reviewedById"=5, "reviewedAt"=now();
SELECT pg_temp.expect_failure($q$
  INSERT INTO "Refund" ("returnId","branchId","registerId","issuedById","paymentRef") VALUES (1,1,1,6,'wrong')
$q$, 'Refund_returnId_branchId_fkey');
INSERT INTO "Refund" ("returnId","branchId","registerId","issuedById","paymentRef") VALUES (1,2,2,6,'paid');
UPDATE "ReturnRequest" SET status='REFUNDED';
SELECT pg_temp.expect_failure($q$
  INSERT INTO "Refund" ("returnId","branchId","registerId","issuedById","paymentRef") VALUES (1,2,2,6,'duplicate')
$q$, 'Refund_returnId_key');

DO $$
BEGIN
  IF (SELECT sum("grossSyp" - "discountSyp" - "refundSyp" - "netCostSyp")
      FROM "ProfitEvent" WHERE "branchId"=1) IS DISTINCT FROM 3500 THEN
    RAISE EXCEPTION 'Expected Damascus gross profit of 3500 SYP';
  END IF;
  IF EXISTS (SELECT FROM "ProfitEvent" WHERE "branchId"=2) THEN
    RAISE EXCEPTION 'Receiving branch must not report the return against its sales';
  END IF;
END;
$$;

-- Test pending work independently from positive stock balances.
UPDATE "Stock" SET available=0, damaged=0;

DO $$
BEGIN
  IF warehouse_in_use(1) OR warehouse_in_use(2) THEN
    RAISE EXCEPTION 'Closed transactions should not block an empty warehouse';
  END IF;
  INSERT INTO "Transfer" (reference,"fromBranchId","toBranchId","sourceId","destinationId","dispatchedById")
  VALUES ('T2',1,2,1,2,1);
  IF NOT warehouse_in_use(1) OR NOT warehouse_in_use(2) THEN
    RAISE EXCEPTION 'Both ends of an in-transit transfer must stay open';
  END IF;
  UPDATE "Transfer" SET status='RECEIVED', "receivedAt"=now(), "receivedById"=4 WHERE reference='T2';
  INSERT INTO "ReturnRequest" (reference,"saleId","branchId","warehouseId","requestedById")
  VALUES ('R2',1,2,2,3);
  IF NOT warehouse_in_use(2) THEN RAISE EXCEPTION 'Open return must block archiving'; END IF;
  INSERT INTO "Adjustment" ("warehouseId","productId",recorded,counted,reason,"requestedAs","requestedById")
  VALUES (1,1,0,1,'Found item','WAREHOUSE_MANAGER',1);
  IF NOT warehouse_in_use(1) THEN RAISE EXCEPTION 'Pending adjustment must block archiving'; END IF;
END;
$$;

SELECT pg_temp.expect_failure($q$
  INSERT INTO "AuditEvent" ("actorId",action,entity,"entityId",details) VALUES (2,'UPDATE','Warehouse',1,'{}')
$q$, 'audit_scope');

SELECT 'BRANCHFLOW_TESTS_PASSED';

ROLLBACK;
