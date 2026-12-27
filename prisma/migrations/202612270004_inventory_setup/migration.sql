BEGIN;

ALTER TABLE "Warehouse" ADD COLUMN "archivedAt" TIMESTAMPTZ(3);
ALTER TABLE "Category" ADD COLUMN "archivedAt" TIMESTAMPTZ(3);
ALTER TABLE "Supplier" ADD COLUMN "archivedAt" TIMESTAMPTZ(3);

-- Company-wide catalog records have no home branch. All other events stay scoped.
ALTER TABLE "AuditEvent" ALTER COLUMN "branchId" DROP NOT NULL;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "audit_scope"
  CHECK (("branchId" IS NULL) = (entity IN ('Category', 'Supplier')));

CREATE FUNCTION warehouse_in_use(warehouse_id integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM "Stock" WHERE "warehouseId" = warehouse_id AND (available > 0 OR damaged > 0))
      OR EXISTS (SELECT FROM "Transfer" WHERE warehouse_id IN ("sourceId","destinationId") AND status = 'IN_TRANSIT')
      OR EXISTS (SELECT FROM "ReturnRequest" WHERE "warehouseId" = warehouse_id AND status IN ('REQUESTED','INSPECTED','APPROVED'))
      OR EXISTS (SELECT FROM "Adjustment" WHERE "warehouseId" = warehouse_id AND decision = 'PENDING')
$$;

-- The row lock, update and audit entry share a transaction even in the local demo.
CREATE FUNCTION manage_inventory_record(actor integer, kind text, home integer, target integer, changes jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  previous jsonb;
  saved jsonb;
  operation text;
  archive_time timestamptz;
BEGIN
  PERFORM id FROM "Employee" WHERE id = actor FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF kind = 'Warehouse' THEN
    PERFORM id FROM "Branch" WHERE id = home AND "archivedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  ELSIF kind NOT IN ('Category','Supplier') OR home IS NOT NULL THEN
    RETURN '{"error":"INVALID_REQUEST"}';
  END IF;
  IF target IS NULL THEN
    operation := 'CREATE';
    CASE kind
      WHEN 'Warehouse' THEN
        INSERT INTO "Warehouse" AS w ("branchId", name) VALUES (home, changes->>'name')
          RETURNING to_jsonb(w) INTO saved;
      WHEN 'Category' THEN
        INSERT INTO "Category" AS c (name) VALUES (changes->>'name') RETURNING to_jsonb(c) INTO saved;
      WHEN 'Supplier' THEN
        INSERT INTO "Supplier" AS s (name, phone) VALUES (changes->>'name', changes->>'phone')
          RETURNING to_jsonb(s) INTO saved;
    END CASE;
  ELSE
    CASE kind
      WHEN 'Warehouse' THEN
        SELECT to_jsonb(w) INTO previous FROM "Warehouse" w
          WHERE id = target AND "branchId" = home FOR UPDATE;
      WHEN 'Category' THEN
        SELECT to_jsonb(c) INTO previous FROM "Category" c WHERE id = target FOR UPDATE;
      WHEN 'Supplier' THEN
        SELECT to_jsonb(s) INTO previous FROM "Supplier" s WHERE id = target FOR UPDATE;
    END CASE;
    IF previous IS NULL THEN RETURN '{"error":"NOT_FOUND"}'; END IF;
    IF previous->>'archivedAt' IS NOT NULL THEN
      IF changes->>'archived' IS DISTINCT FROM 'false' THEN RETURN '{"error":"ALREADY_ARCHIVED"}'; END IF;
      operation := 'RESTORE';
    ELSIF changes->>'archived' = 'true' THEN
      IF kind = 'Warehouse' AND warehouse_in_use(target) THEN
        RETURN '{"error":"WAREHOUSE_IN_USE"}';
      ELSIF kind = 'Category' AND EXISTS (SELECT FROM "Product" WHERE "categoryId" = target AND active) THEN
        RETURN '{"error":"CATEGORY_IN_USE"}';
      ELSIF kind = 'Supplier' AND EXISTS (
        SELECT FROM "ProductSupplier" ps JOIN "Product" p ON p.id = ps."productId"
        WHERE ps."supplierId" = target AND p.active
      ) THEN
        RETURN '{"error":"SUPPLIER_IN_USE"}';
      END IF;
      operation := 'ARCHIVE';
      archive_time := now();
    ELSE
      operation := 'UPDATE';
    END IF;
    CASE kind
      WHEN 'Warehouse' THEN
        UPDATE "Warehouse" w SET name = coalesce(changes->>'name',name), "archivedAt" = archive_time
          WHERE id = target AND "branchId" = home RETURNING to_jsonb(w) INTO saved;
      WHEN 'Category' THEN
        UPDATE "Category" c SET name = coalesce(changes->>'name',name), "archivedAt" = archive_time
          WHERE id = target RETURNING to_jsonb(c) INTO saved;
      WHEN 'Supplier' THEN
        UPDATE "Supplier" s SET name = coalesce(changes->>'name',name), "archivedAt" = archive_time,
          phone = CASE WHEN changes ? 'phone' THEN changes->>'phone' ELSE phone END
          WHERE id = target RETURNING to_jsonb(s) INTO saved;
    END CASE;
  END IF;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (home, actor, operation, kind, (saved->>'id')::integer,
          jsonb_build_object('before', previous, 'after', saved));
  RETURN saved;
EXCEPTION WHEN unique_violation THEN
  RETURN '{"error":"NAME_EXISTS"}';
END;
$$;

COMMIT;
