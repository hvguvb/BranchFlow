-- Keep the custom checks when evolving this migration with Prisma.
BEGIN;

CREATE TYPE "Role" AS ENUM ('OPERATIONS_MANAGER', 'BRANCH_MANAGER', 'WAREHOUSE_MANAGER', 'ACCOUNTANT', 'SALES_STAFF', 'EMPLOYEE');
CREATE TYPE "ReturnStatus" AS ENUM ('REQUESTED', 'INSPECTED', 'APPROVED', 'REJECTED', 'REFUNDED');
CREATE TYPE "ItemCondition" AS ENUM ('SELLABLE', 'DAMAGED');
CREATE TYPE "TransferStatus" AS ENUM ('IN_TRANSIT', 'RECEIVED');
CREATE TYPE "Decision" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "MovementKind" AS ENUM ('OPENING', 'SALE', 'RETURN', 'DISPATCH', 'RECEIPT', 'ADJUSTMENT');

CREATE TABLE "Branch" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL
);
CREATE UNIQUE INDEX "Branch_code_key" ON "Branch" ("code");

CREATE TABLE "Employee" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "branchId" INTEGER NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Employee_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Employee_email_key" ON "Employee" ("email");

CREATE TABLE "EmployeeRole" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "employeeId" INTEGER NOT NULL,
  "role" "Role" NOT NULL,
  CONSTRAINT "EmployeeRole_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "EmployeeRole_employeeId_role_key" ON "EmployeeRole" ("employeeId", "role");

CREATE TABLE "Session" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "employeeId" INTEGER NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "revokedAt" TIMESTAMPTZ(3),
  CONSTRAINT "Session_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session" ("tokenHash");
CREATE INDEX "Session_employeeId_idx" ON "Session" ("employeeId");

CREATE TABLE "Warehouse" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "branchId" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  CONSTRAINT "Warehouse_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Warehouse_branchId_name_key" ON "Warehouse" ("branchId", "name");
CREATE UNIQUE INDEX "Warehouse_id_branchId_key" ON "Warehouse" ("id", "branchId");

CREATE TABLE "Register" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "branchId" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "openingSyp" DECIMAL(18,2) NOT NULL DEFAULT 0,
  CONSTRAINT "Register_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "opening_nonnegative" CHECK ("openingSyp" >= 0)
);
CREATE UNIQUE INDEX "Register_branchId_name_key" ON "Register" ("branchId", "name");
CREATE UNIQUE INDEX "Register_id_branchId_key" ON "Register" ("id", "branchId");

CREATE TABLE "Category" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL
);
CREATE UNIQUE INDEX "Category_name_key" ON "Category" ("name");

CREATE TABLE "Supplier" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "phone" TEXT
);


CREATE TABLE "Product" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "sku" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "categoryId" INTEGER NOT NULL,
  "priceSyp" DECIMAL(18,2) NOT NULL,
  "costSyp" DECIMAL(18,2) NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "prices_nonnegative" CHECK ("priceSyp" >= 0 AND "costSyp" >= 0)
);
CREATE UNIQUE INDEX "Product_sku_key" ON "Product" ("sku");
CREATE INDEX "Product_categoryId_idx" ON "Product" ("categoryId");

CREATE TABLE "ProductSupplier" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "productId" INTEGER NOT NULL,
  "supplierId" INTEGER NOT NULL,
  CONSTRAINT "ProductSupplier_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ProductSupplier_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "ProductSupplier_productId_supplierId_key" ON "ProductSupplier" ("productId", "supplierId");
CREATE INDEX "ProductSupplier_supplierId_idx" ON "ProductSupplier" ("supplierId");

CREATE TABLE "Stock" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "warehouseId" INTEGER NOT NULL,
  "productId" INTEGER NOT NULL,
  "available" INTEGER NOT NULL DEFAULT 0,
  "damaged" INTEGER NOT NULL DEFAULT 0,
  "lowThreshold" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "Stock_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Stock_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "stock_nonnegative" CHECK ("available" >= 0 AND "damaged" >= 0 AND "lowThreshold" >= 0)
);
CREATE UNIQUE INDEX "Stock_warehouseId_productId_key" ON "Stock" ("warehouseId", "productId");
CREATE INDEX "Stock_productId_idx" ON "Stock" ("productId");

CREATE TABLE "Sale" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "invoiceNo" TEXT NOT NULL,
  "branchId" INTEGER NOT NULL,
  "warehouseId" INTEGER NOT NULL,
  "registerId" INTEGER NOT NULL,
  "soldById" INTEGER NOT NULL,
  "soldAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Sale_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Sale_warehouseId_branchId_fkey" FOREIGN KEY ("warehouseId", "branchId") REFERENCES "Warehouse" ("id", "branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Sale_registerId_branchId_fkey" FOREIGN KEY ("registerId", "branchId") REFERENCES "Register" ("id", "branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Sale_soldById_fkey" FOREIGN KEY ("soldById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Sale_invoiceNo_key" ON "Sale" ("invoiceNo");
CREATE INDEX "Sale_branchId_soldAt_idx" ON "Sale" ("branchId", "soldAt");
CREATE INDEX "Sale_registerId_idx" ON "Sale" ("registerId");

CREATE TABLE "SaleLine" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "saleId" INTEGER NOT NULL,
  "productId" INTEGER NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unitPriceSyp" DECIMAL(18,2) NOT NULL,
  "unitCostSyp" DECIMAL(18,2) NOT NULL,
  "discountSyp" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "grantedById" INTEGER,
  CONSTRAINT "SaleLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "SaleLine_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "SaleLine_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "sale_quantity" CHECK ("quantity" > 0),
  CONSTRAINT "sale_amounts" CHECK ("unitPriceSyp" >= 0 AND "unitCostSyp" >= 0 AND "discountSyp" BETWEEN 0 AND "quantity" * "unitPriceSyp"),
  CONSTRAINT "discount_actor" CHECK (("discountSyp" > 0) = ("grantedById" IS NOT NULL))
);
CREATE UNIQUE INDEX "SaleLine_id_saleId_key" ON "SaleLine" ("id", "saleId");
CREATE INDEX "SaleLine_saleId_idx" ON "SaleLine" ("saleId");
CREATE INDEX "SaleLine_productId_idx" ON "SaleLine" ("productId");

CREATE TABLE "ReturnRequest" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "reference" TEXT NOT NULL,
  "saleId" INTEGER NOT NULL,
  "branchId" INTEGER NOT NULL,
  "warehouseId" INTEGER NOT NULL,
  "status" "ReturnStatus" NOT NULL DEFAULT 'REQUESTED',
  "requestedById" INTEGER NOT NULL,
  "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "inspectedById" INTEGER,
  "inspectedAt" TIMESTAMPTZ(3),
  "reviewedById" INTEGER,
  "reviewedAt" TIMESTAMPTZ(3),
  CONSTRAINT "ReturnRequest_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ReturnRequest_warehouseId_branchId_fkey" FOREIGN KEY ("warehouseId", "branchId") REFERENCES "Warehouse" ("id", "branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ReturnRequest_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ReturnRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ReturnRequest_inspectedById_fkey" FOREIGN KEY ("inspectedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ReturnRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "inspection_state" CHECK (("status" <> 'REQUESTED') = ("inspectedById" IS NOT NULL) AND ("inspectedById" IS NULL) = ("inspectedAt" IS NULL)),
  CONSTRAINT "review_state" CHECK (("status" IN ('APPROVED','REJECTED','REFUNDED')) = ("reviewedById" IS NOT NULL) AND ("reviewedById" IS NULL) = ("reviewedAt" IS NULL))
);
CREATE UNIQUE INDEX "ReturnRequest_reference_key" ON "ReturnRequest" ("reference");
CREATE UNIQUE INDEX "ReturnRequest_id_saleId_key" ON "ReturnRequest" ("id", "saleId");
CREATE UNIQUE INDEX "ReturnRequest_id_branchId_key" ON "ReturnRequest" ("id", "branchId");
CREATE INDEX "ReturnRequest_branchId_status_idx" ON "ReturnRequest" ("branchId", "status");
CREATE INDEX "ReturnRequest_saleId_idx" ON "ReturnRequest" ("saleId");

CREATE TABLE "ReturnLine" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "returnId" INTEGER NOT NULL,
  "saleId" INTEGER NOT NULL,
  "saleLineId" INTEGER NOT NULL,
  "quantity" INTEGER NOT NULL,
  "received" INTEGER,
  "condition" "ItemCondition",
  "refundSyp" DECIMAL(18,2) NOT NULL,
  CONSTRAINT "ReturnLine_returnId_saleId_fkey" FOREIGN KEY ("returnId", "saleId") REFERENCES "ReturnRequest" ("id", "saleId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ReturnLine_saleLineId_saleId_fkey" FOREIGN KEY ("saleLineId", "saleId") REFERENCES "SaleLine" ("id", "saleId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "return_quantity" CHECK ("quantity" > 0 AND "refundSyp" >= 0),
  CONSTRAINT "inspected_quantity" CHECK (("received" IS NULL) = ("condition" IS NULL) AND ("received" IS NULL OR "received" BETWEEN 0 AND "quantity"))
);
CREATE UNIQUE INDEX "ReturnLine_returnId_saleLineId_key" ON "ReturnLine" ("returnId", "saleLineId");
CREATE INDEX "ReturnLine_saleLineId_idx" ON "ReturnLine" ("saleLineId");

CREATE TABLE "Refund" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "returnId" INTEGER NOT NULL,
  "branchId" INTEGER NOT NULL,
  "registerId" INTEGER NOT NULL,
  "issuedById" INTEGER NOT NULL,
  "paymentRef" TEXT NOT NULL,
  "paidAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Refund_registerId_branchId_fkey" FOREIGN KEY ("registerId", "branchId") REFERENCES "Register" ("id", "branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Refund_returnId_branchId_fkey" FOREIGN KEY ("returnId", "branchId") REFERENCES "ReturnRequest" ("id", "branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Refund_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "Refund_paymentRef_key" ON "Refund" ("paymentRef");
CREATE UNIQUE INDEX "Refund_returnId_key" ON "Refund" ("returnId");
CREATE UNIQUE INDEX "Refund_returnId_branchId_key" ON "Refund" ("returnId", "branchId");
CREATE INDEX "Refund_branchId_paidAt_idx" ON "Refund" ("branchId", "paidAt");
CREATE INDEX "Refund_registerId_idx" ON "Refund" ("registerId");

CREATE TABLE "Transfer" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "reference" TEXT NOT NULL,
  "fromBranchId" INTEGER NOT NULL,
  "toBranchId" INTEGER NOT NULL,
  "sourceId" INTEGER NOT NULL,
  "destinationId" INTEGER NOT NULL,
  "status" "TransferStatus" NOT NULL DEFAULT 'IN_TRANSIT',
  "dispatchedById" INTEGER NOT NULL,
  "dispatchedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "receivedById" INTEGER,
  "receivedAt" TIMESTAMPTZ(3),
  CONSTRAINT "Transfer_sourceId_fromBranchId_fkey" FOREIGN KEY ("sourceId", "fromBranchId") REFERENCES "Warehouse" ("id", "branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Transfer_destinationId_toBranchId_fkey" FOREIGN KEY ("destinationId", "toBranchId") REFERENCES "Warehouse" ("id", "branchId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Transfer_dispatchedById_fkey" FOREIGN KEY ("dispatchedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Transfer_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "different_branches" CHECK ("fromBranchId" <> "toBranchId"),
  CONSTRAINT "receipt_state" CHECK (("status" = 'RECEIVED') = ("receivedById" IS NOT NULL) AND ("receivedById" IS NULL) = ("receivedAt" IS NULL))
);
CREATE UNIQUE INDEX "Transfer_reference_key" ON "Transfer" ("reference");
CREATE INDEX "Transfer_fromBranchId_status_idx" ON "Transfer" ("fromBranchId", "status");
CREATE INDEX "Transfer_toBranchId_status_idx" ON "Transfer" ("toBranchId", "status");

CREATE TABLE "TransferLine" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "transferId" INTEGER NOT NULL,
  "productId" INTEGER NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "TransferLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "TransferLine_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "Transfer" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "transfer_quantity" CHECK ("quantity" > 0)
);
CREATE UNIQUE INDEX "TransferLine_transferId_productId_key" ON "TransferLine" ("transferId", "productId");

CREATE TABLE "Adjustment" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "warehouseId" INTEGER NOT NULL,
  "productId" INTEGER NOT NULL,
  "recorded" INTEGER NOT NULL,
  "counted" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "requestedAs" "Role" NOT NULL,
  "requestedById" INTEGER NOT NULL,
  "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decision" "Decision" NOT NULL DEFAULT 'PENDING',
  "reviewedById" INTEGER,
  "reviewedAt" TIMESTAMPTZ(3),
  CONSTRAINT "Adjustment_warehouseId_productId_fkey" FOREIGN KEY ("warehouseId", "productId") REFERENCES "Stock" ("warehouseId", "productId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Adjustment_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "Adjustment_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "documented_count" CHECK ("recorded" >= 0 AND "counted" >= 0 AND "recorded" <> "counted" AND btrim("reason") <> ''),
  CONSTRAINT "requester_role" CHECK ("requestedAs" IN ('WAREHOUSE_MANAGER','BRANCH_MANAGER')),
  CONSTRAINT "independent_review" CHECK ("requestedById" <> "reviewedById"),
  CONSTRAINT "decision_state" CHECK (("decision" = 'PENDING') = ("reviewedById" IS NULL) AND ("reviewedById" IS NULL) = ("reviewedAt" IS NULL))
);
CREATE INDEX "Adjustment_warehouseId_decision_idx" ON "Adjustment" ("warehouseId", "decision");

CREATE TABLE "StockMovement" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "eventKey" TEXT NOT NULL,
  "warehouseId" INTEGER NOT NULL,
  "productId" INTEGER NOT NULL,
  "kind" "MovementKind" NOT NULL,
  "delta" INTEGER NOT NULL,
  "condition" "ItemCondition" NOT NULL,
  "actorId" INTEGER NOT NULL,
  "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "saleLineId" INTEGER,
  "returnLineId" INTEGER,
  "transferLineId" INTEGER,
  "adjustmentId" INTEGER,
  CONSTRAINT "StockMovement_warehouseId_productId_fkey" FOREIGN KEY ("warehouseId", "productId") REFERENCES "Stock" ("warehouseId", "productId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "StockMovement_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "StockMovement_saleLineId_fkey" FOREIGN KEY ("saleLineId") REFERENCES "SaleLine" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "StockMovement_returnLineId_fkey" FOREIGN KEY ("returnLineId") REFERENCES "ReturnLine" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "StockMovement_transferLineId_fkey" FOREIGN KEY ("transferLineId") REFERENCES "TransferLine" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "StockMovement_adjustmentId_fkey" FOREIGN KEY ("adjustmentId") REFERENCES "Adjustment" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "movement_source" CHECK (num_nonnulls("saleLineId","returnLineId","transferLineId","adjustmentId") = CASE
      WHEN "kind" = 'OPENING' THEN 0 ELSE 1 END AND CASE "kind"
      WHEN 'SALE' THEN "saleLineId" IS NOT NULL AND "delta" < 0
      WHEN 'RETURN' THEN "returnLineId" IS NOT NULL AND "delta" > 0
      WHEN 'DISPATCH' THEN "transferLineId" IS NOT NULL AND "delta" < 0
      WHEN 'RECEIPT' THEN "transferLineId" IS NOT NULL AND "delta" > 0
      WHEN 'ADJUSTMENT' THEN "adjustmentId" IS NOT NULL AND "delta" <> 0 ELSE "delta" > 0 END)
);
CREATE UNIQUE INDEX "StockMovement_eventKey_key" ON "StockMovement" ("eventKey");
CREATE INDEX "StockMovement_warehouseId_productId_occurredAt_idx" ON "StockMovement" ("warehouseId", "productId", "occurredAt");
CREATE UNIQUE INDEX "StockMovement_saleLineId_key" ON "StockMovement" ("saleLineId");
CREATE UNIQUE INDEX "StockMovement_returnLineId_key" ON "StockMovement" ("returnLineId");
CREATE UNIQUE INDEX "StockMovement_transferLineId_kind_key" ON "StockMovement" ("transferLineId", "kind");
CREATE UNIQUE INDEX "StockMovement_adjustmentId_key" ON "StockMovement" ("adjustmentId");

CREATE TABLE "AuditEvent" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "branchId" INTEGER NOT NULL,
  "actorId" INTEGER NOT NULL,
  "action" TEXT NOT NULL,
  "entity" TEXT NOT NULL,
  "entityId" INTEGER NOT NULL,
  "details" JSONB NOT NULL,
  "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditEvent_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "AuditEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "AuditEvent_branchId_occurredAt_idx" ON "AuditEvent" ("branchId", "occurredAt");
CREATE INDEX "AuditEvent_entity_entityId_idx" ON "AuditEvent" ("entity", "entityId");

COMMIT;
