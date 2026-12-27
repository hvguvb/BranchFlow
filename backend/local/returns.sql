INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
SELECT 2,'sales@example.com','Aleppo sales',"passwordHash" FROM "Employee" WHERE id=1;
INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
SELECT 2,'accountant@example.com','Aleppo accountant',"passwordHash" FROM "Employee" WHERE id=1;
INSERT INTO "EmployeeRole" ("employeeId",role) VALUES (4,'SALES_STAFF'),(5,'ACCOUNTANT');
