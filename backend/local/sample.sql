INSERT INTO "Branch" (code,name) VALUES ('ALP','Aleppo');
INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
SELECT 2,'manager@example.com','Manager',"passwordHash" FROM "Employee" WHERE id=1;
INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (2,'BRANCH_MANAGER');
INSERT INTO "Category" (name) VALUES ('Accessories');
INSERT INTO "Product" (sku,name,"categoryId","priceSyp","costSyp") VALUES ('CAB-01','USB-C cable',1,500,200);
INSERT INTO "Supplier" (name) VALUES ('Demo Cable Supply');
INSERT INTO "ProductSupplier" ("productId","supplierId") VALUES (1,1);
INSERT INTO "Warehouse" ("branchId",name) VALUES (1,'Damascus warehouse'),(2,'Aleppo warehouse');
INSERT INTO "Stock" ("warehouseId","productId",available) VALUES (1,1,40),(2,1,2);
INSERT INTO "Register" ("branchId",name) VALUES (2,'North');
INSERT INTO "Sale" ("invoiceNo","branchId","warehouseId","registerId","soldById","soldAt")
VALUES ('ALP1',2,2,1,2,'2026-01-01T00:00:00Z');
INSERT INTO "SaleLine" ("saleId","productId",quantity,"unitPriceSyp","unitCostSyp")
VALUES (1,1,2,500,200);
