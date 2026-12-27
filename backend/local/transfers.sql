WITH employee AS (
  INSERT INTO "Employee" ("branchId",email,name,"passwordHash")
  SELECT 1,'damascus@example.com','Damascus warehouse manager',"passwordHash" FROM "Employee" WHERE id=1
  RETURNING id
)
INSERT INTO "EmployeeRole" ("employeeId",role) SELECT id,'WAREHOUSE_MANAGER' FROM employee;
