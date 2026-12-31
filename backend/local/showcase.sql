-- Disposable demo only. Extend the small fixtures after bootstrap, never a migration.
BEGIN;
SET LOCAL TIME ZONE 'Asia/Damascus';

INSERT INTO "Branch" (code,name) VALUES ('HMS','Homs');
INSERT INTO "Warehouse" ("branchId",name) VALUES (3,'Homs warehouse'),(2,'Aleppo showroom');
INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
SELECT home,username || '@example.com',label,e."passwordHash" FROM "Employee" e CROSS JOIN
  (VALUES (1,'dam-manager','Rana Khalil'),(1,'dam-sales','Anas Saad'),
          (3,'hms-manager','Noor Saleh'),(3,'hms-sales','Omar Nasser'),(3,'hms-warehouse','Samer Ali'),
          (2,'leila','Leila Ahmad'),(2,'zein','Zein Hasan'),
          (1,'dam-accountant','Tala Omar'),(3,'hms-accountant','Ziad Naser')) AS people(home,username,label)
WHERE e.id=1;
INSERT INTO "EmployeeRole" ("employeeId",role)
SELECT id, CASE WHEN email LIKE '%-manager@%' THEN 'BRANCH_MANAGER'
                WHEN email LIKE '%-warehouse@%' THEN 'WAREHOUSE_MANAGER'
                WHEN email LIKE '%-accountant@%' THEN 'ACCOUNTANT'
                WHEN email='zein@example.com' THEN 'EMPLOYEE'
                ELSE 'SALES_STAFF' END::"Role"
FROM "Employee" WHERE id>6;
UPDATE "Employee" SET name=CASE id WHEN 1 THEN 'Lina Omar' WHEN 2 THEN 'Hala Youssef'
  WHEN 3 THEN 'Fadi Ibrahim' WHEN 4 THEN 'Rami Ahmad' WHEN 5 THEN 'Maya Saleh'
  WHEN 6 THEN 'Karim Ali' END WHERE id BETWEEN 1 AND 6;

INSERT INTO "Category" (name) VALUES ('Audio'),('Power'),('Keyboards & mice'),('Data storage');
INSERT INTO "Supplier" (name) VALUES ('Levant Digital'),('Atlas Audio'),('Barada Computing');
INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp") VALUES
  ('CHG-20','20W USB-C charger',3,85000,59000),
  ('AUD-01','Wireless earbuds',2,235000,171000),
  ('MSE-02','Silent wireless mouse',4,72000,46000),
  ('HUB-06','6-port USB-C hub',1,195000,138000),
  ('KEY-60','Compact keyboard',4,165000,118000),
  ('PWR-10','10,000 mAh power bank',3,275000,199000),
  ('SSD-50','Portable SSD 500 GB',5,560000,435000),
  ('SPK-03','Mini Bluetooth speaker',2,145000,99000),
  ('USB-64','64 GB flash drive',5,56000,37000),
  ('PAD-01','Desk mat',1,42000,25500),
  ('MIC-07','Clip-on microphone',2,119000,80000);
INSERT INTO "ProductSupplier" ("productId","supplierId")
SELECT id,CASE "categoryId" WHEN 2 THEN 3 WHEN 3 THEN 2 ELSE 4 END FROM "Product" WHERE id>1;
INSERT INTO "ProductSupplier" ("productId","supplierId") VALUES (2,1),(5,2),(8,2);
UPDATE "Register" SET "openingSyp"=350000 WHERE id=1;
INSERT INTO "Register" ("branchId",name,"openingSyp") VALUES
  (1,'Main',750000),(3,'Homs Central',280000),(2,'Showroom',190000);

-- Use the same stock, sale, count, and return functions as the application.
-- Abort startup if a sample operation fails instead of showing a partial demo.
CREATE FUNCTION pg_temp.checked(result jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF result IS NULL OR result ? 'error' THEN RAISE EXCEPTION 'Invalid demo operation %',result; END IF;
  RETURN result;
END $$;

DO $$
DECLARE
  w record;
  p integer;
  d integer;
  b integer;
  ref text;
  till integer;
  actor integer;
  invoice jsonb;
  items jsonb;
  target integer;
  observed integer;
  stamp timestamptz;
BEGIN
  FOR w IN SELECT id,"branchId" FROM "Warehouse" ORDER BY id LOOP
    FOR p IN 1..12 LOOP
      IF p=1 AND w.id IN (1,2) THEN CONTINUE; END IF;
      PERFORM pg_temp.checked(configure_stock(1,w."branchId",w.id,p,
        CASE WHEN p=12 THEN w.id ELSE 65+(w.id*17+p*11)%38 END,5));
    END LOOP;
  END LOOP;
  UPDATE "StockMovement" SET "occurredAt"=now()-interval '50 days' WHERE kind='OPENING' AND "productId">1;
  -- Two sales per day across three branches. Retain the original ALP1 fixture.
  FOR d IN REVERSE 41..0 LOOP
    FOR b IN 1..3 LOOP
      IF b=1+d%3 THEN CONTINUE; END IF;
      SELECT id INTO actor FROM "Employee" WHERE email=CASE b
        WHEN 1 THEN 'dam-sales@example.com' WHEN 2 THEN 'sales@example.com' ELSE 'hms-sales@example.com' END;
      till := CASE b WHEN 1 THEN 2 WHEN 2 THEN 1 ELSE 3 END;
      ref := 'POS-' || b || '-' || (1000+41-d);
      items := jsonb_build_array(jsonb_build_object('productId',2+(d*3+b)%10,
        'quantity',1+(d+b)%3,'discountSyp','0'));
      invoice := pg_temp.checked(checkout_sale(actor,b,b,till,ref,items))->'invoice';
      stamp := date_trunc('day',now()) - make_interval(days=>d)
        + CASE WHEN d=0 THEN (now()-date_trunc('day',now()))/2 ELSE make_interval(hours=>10+b*2) END;
      UPDATE "Sale" SET "soldAt"=stamp WHERE id=(invoice->>'id')::int;
      UPDATE "StockMovement" SET "occurredAt"=stamp WHERE "saleLineId"=(invoice->'lines'->0->>'id')::int;
      UPDATE "AuditEvent" SET details=invoice_details((invoice->>'id')::int)
        WHERE entity='Sale' AND "entityId"=(invoice->>'id')::int;
    END LOOP;
  END LOOP;
  -- DAM-1001 is free for a new cross-branch return. The next examples
  -- populate inspection, approval, payment, paid, rejected and zero-receipt cases.
  FOR p IN 1..7 LOOP
    b := CASE WHEN p%2=1 THEN 1 ELSE 2 END;
    ref := (CASE WHEN b=1 THEN 'DAM-' ELSE 'ALP-' END) || (1000+p);
    items := jsonb_build_array(jsonb_build_object('productId',2,'quantity',3,'discountSyp','15000'),
                               jsonb_build_object('productId',p+2,'quantity',1,'discountSyp','0'));
    invoice := pg_temp.checked(checkout_sale(1,b,b,3-b,ref,items))->'invoice';
    IF p=1 THEN CONTINUE; END IF;
    SELECT jsonb_agg(jsonb_build_object('saleLineId',l.id,'quantity',least(l.quantity,2)))
      INTO items FROM "SaleLine" l WHERE l."saleId"=(invoice->>'id')::int;
    target := (pg_temp.checked(request_return(4,2,2,'RET-' || (1000+p),ref,items))->>'id')::int;
    IF p=2 THEN CONTINUE; END IF;
    SELECT jsonb_agg(jsonb_build_object('saleLineId',l.id,'received',CASE WHEN p=7 THEN 0 ELSE 1 END,
      'condition',CASE WHEN l."productId"=2 THEN 'SELLABLE' ELSE 'DAMAGED' END))
      INTO items FROM "SaleLine" l WHERE l."saleId"=(invoice->>'id')::int;
    PERFORM pg_temp.checked(inspect_return(3,2,target,items));
    IF p IN (3,7) THEN CONTINUE; END IF;
    PERFORM pg_temp.checked(review_return(2,2,target,CASE WHEN p=6 THEN 'REJECTED' ELSE 'APPROVED' END));
    IF p=5 THEN PERFORM pg_temp.checked(pay_return(5,2,target,1,'CASH-1005')); END IF;
  END LOOP;
  SELECT available INTO observed FROM "Stock" WHERE "warehouseId"=2 AND "productId"=3;
  PERFORM pg_temp.checked(request_adjustment(3,2,2,3,observed-1,'Shelf check after unpacking','WAREHOUSE_MANAGER',observed));
  SELECT available INTO observed FROM "Stock" WHERE "warehouseId"=2 AND "productId"=4;
  PERFORM pg_temp.checked(request_adjustment(2,2,2,4,observed+2,'Two units found in the display case','BRANCH_MANAGER',observed));
  PERFORM pg_temp.checked(dispatch_transfer(6,1,2,1,2,'MOVE-101','[{"productId":5,"quantity":3}]'));
  SELECT id INTO actor FROM "Employee" WHERE email='dam-accountant@example.com';
  PERFORM pg_temp.checked(post_expense(actor,1,2,'EXP-1005','UTILITIES','Electricity bill',86000,cash_day()));
  PERFORM pg_temp.checked(post_expense(actor,1,2,'EXP-1006','TRANSPORT','Local delivery',26000,cash_day()));
  SELECT id INTO actor FROM "Employee" WHERE email='hms-accountant@example.com';
  PERFORM pg_temp.checked(post_expense(actor,3,3,'EXP-1007','RENT','Showroom rent',195000,cash_day()));
  PERFORM pg_temp.checked(post_expense(5,2,4,'EXP-1002','SUPPLIES','Receipt rolls',28000,cash_day()));
  PERFORM pg_temp.checked(post_expense(5,2,1,'EXP-1003','MAINTENANCE','Printer service',64000,cash_day()));
  PERFORM pg_temp.checked(post_expense(5,2,4,'EXP-1004','TRANSPORT','Delivery to showroom',9500,cash_day()));
  PERFORM pg_temp.checked(post_expense(5,2,1,'EXP-1001','TRANSPORT','Local delivery',15000,cash_day()));
  PERFORM pg_temp.checked(order_purchase(1,2,2,2,'PO-1001',
    '[{"productId":2,"quantity":12,"unitCostSyp":"58000"},{"productId":5,"quantity":3,"unitCostSyp":"135000"}]'));
  PERFORM pg_temp.checked(order_purchase(1,1,1,3,'PO-1002',
    '[{"productId":3,"quantity":8,"unitCostSyp":"171000"}]'));
  -- Two received orders, one partly paid, plus an outstanding voucher.
  target := (pg_temp.checked(order_purchase(1,2,4,2,'PO-1003',
    '[{"productId":2,"quantity":10,"unitCostSyp":"58000"}]'))->'order'->>'id')::int;
  PERFORM pg_temp.checked(finish_purchase(3,2,target,'PO-1003','RECEIVED'));
  p := (pg_temp.checked(authorize_supplier_payment(1,2,target,'SP-1001',100000))->>'id')::int;
  PERFORM pg_temp.checked(settle_supplier_payment(5,2,p,'SP-1001',1,cash_day()));
  PERFORM pg_temp.checked(authorize_supplier_payment(1,2,target,'SP-1002',80000));
  target := (pg_temp.checked(order_purchase(1,2,4,3,'PO-1004',
    '[{"productId":3,"quantity":2,"unitCostSyp":"171000"}]'))->'order'->>'id')::int;
  PERFORM pg_temp.checked(finish_purchase(3,2,target,'PO-1004','RECEIVED'));
  PERFORM pg_temp.checked(save_customer(5,2,NULL,'Samer Ali','+963900000001',true));
  PERFORM pg_temp.checked(save_customer(5,2,NULL,'ريم أحمد','+963900000002',true));
  invoice := pg_temp.checked(sell_invoice(4,2,2,1,'CR-1001',
    '[{"productId":2,"quantity":2,"discountSyp":0}]',1,20000))->'invoice';
  PERFORM pg_temp.checked(collect_invoice(5,2,(invoice->>'id')::int,1,'RC-1001',50000,cash_day()));
  PERFORM pg_temp.checked(manage_inventory_record(1,'Category',NULL,5,'{"name":"Storage"}'));
END $$;
COMMIT;
