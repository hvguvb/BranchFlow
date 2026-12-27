BEGIN;

ALTER TABLE "Branch" ADD COLUMN "archivedAt" TIMESTAMPTZ(3);
CREATE INDEX "Employee_branchId_active_idx" ON "Employee" ("branchId", active);

-- Check the current role again inside the write, including after any lock wait.
CREATE FUNCTION is_active_operations(actor integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM "Employee" e JOIN "EmployeeRole" r ON r."employeeId"=e.id
                 WHERE e.id=actor AND e.active AND r.role='OPERATIONS_MANAGER')
$$;

-- Each command runs as a single statement, including the corresponding audit entries.
CREATE FUNCTION manage_branch(actor integer, target integer, changes jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  previous "Branch"%ROWTYPE;
  saved "Branch"%ROWTYPE;
  operation text;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  IF target IS NULL THEN
    INSERT INTO "Branch" (code, name) VALUES (changes->>'code', changes->>'name') RETURNING * INTO saved;
    operation := 'CREATE';
  ELSE
    SELECT * INTO previous FROM "Branch" WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
    operation := 'UPDATE';
    IF changes->>'archived' = 'true' THEN
      IF previous."archivedAt" IS NOT NULL THEN RETURN '{"error":"BRANCH_ARCHIVED"}'; END IF;
      IF EXISTS (SELECT FROM "Employee" WHERE "branchId"=target AND active)
        OR EXISTS (SELECT FROM "Stock" s JOIN "Warehouse" w ON w.id=s."warehouseId"
                   WHERE w."branchId"=target AND (s.available > 0 OR s.damaged > 0))
        OR EXISTS (SELECT FROM "Transfer" WHERE target IN ("fromBranchId","toBranchId") AND status='IN_TRANSIT')
        OR EXISTS (SELECT FROM "ReturnRequest" WHERE "branchId"=target AND status IN ('REQUESTED','INSPECTED','APPROVED'))
        OR EXISTS (SELECT FROM "Adjustment" a JOIN "Warehouse" w ON w.id=a."warehouseId"
                   WHERE w."branchId"=target AND a.decision='PENDING')
      THEN RETURN '{"error":"BRANCH_IN_USE"}'; END IF;
      operation := 'ARCHIVE';
    ELSIF previous."archivedAt" IS NOT NULL THEN
      IF changes->>'archived' IS DISTINCT FROM 'false' THEN RETURN '{"error":"BRANCH_ARCHIVED"}'; END IF;
      operation := 'RESTORE';
    END IF;
    UPDATE "Branch" SET code = coalesce(changes->>'code',code), name = coalesce(changes->>'name',name),
      "archivedAt" = CASE WHEN operation = 'ARCHIVE' THEN now() ELSE NULL END
    WHERE id=target RETURNING * INTO saved;
  END IF;
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (saved.id, actor, operation, 'Branch', saved.id,
          jsonb_build_object('before', to_jsonb(previous), 'after', to_jsonb(saved)));
  RETURN to_jsonb(saved);
EXCEPTION WHEN unique_violation THEN
  RETURN '{"error":"BRANCH_CODE_EXISTS"}';
END;
$$;

-- Explicit projection keeps password hashes out of both responses and audit history.
CREATE FUNCTION employee_profile(employee_id integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id',e.id, 'branchId',e."branchId", 'name',e.name, 'email',e.email,
          'active',e.active, 'roles',ARRAY(SELECT role FROM "EmployeeRole" WHERE "employeeId"=e.id ORDER BY role))
  FROM "Employee" e WHERE e.id=employee_id
$$;

CREATE FUNCTION manage_employee(actor integer, home integer, target integer, changes jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  destination integer := coalesce((changes->>'branchId')::integer, home);
  previous jsonb;
  saved jsonb;
  operation text;
  event_details jsonb;
BEGIN
  -- Lock source and destination in the same order as other staff moves. A branch
  -- cannot be archived between checking its status and assigning an employee.
  PERFORM id FROM "Employee" WHERE id IN (actor,target) ORDER BY id FOR UPDATE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  PERFORM id FROM "Branch" WHERE id IN (home, destination) ORDER BY id FOR SHARE;
  IF NOT EXISTS (SELECT FROM "Branch" WHERE id=destination AND "archivedAt" IS NULL)
    OR NOT EXISTS (SELECT FROM "Branch" WHERE id=home AND "archivedAt" IS NULL)
  THEN RETURN '{"error":"BRANCH_NOT_FOUND"}'; END IF;
  IF target IS NULL THEN
    INSERT INTO "Employee" ("branchId",name,email,"passwordHash")
    VALUES (home,changes->>'name',changes->>'email',changes->>'passwordHash') RETURNING id INTO target;
    operation := 'CREATE';
  ELSE
    IF NOT EXISTS (SELECT FROM "Employee" WHERE id=target AND "branchId"=home)
    THEN RETURN '{"error":"EMPLOYEE_NOT_FOUND"}'; END IF;
    previous := employee_profile(target);
    IF actor=target AND (changes ? 'roles' OR changes ? 'active' OR destination <> home) THEN
      RETURN '{"error":"SELF_ACCESS_CHANGE"}';
    END IF;
    UPDATE "Employee" SET name = coalesce(changes->>'name', name),
      email = coalesce(changes->>'email', email), "branchId" = destination,
      active = coalesce((changes->>'active')::boolean, active),
      "passwordHash" = coalesce(changes->>'passwordHash', "passwordHash")
    WHERE id=target;
    operation := CASE
      WHEN destination <> home THEN 'TRANSFER_IN'
      WHEN changes->>'active' = 'false' THEN 'DEACTIVATE'
      WHEN changes->>'active' = 'true' THEN 'REACTIVATE'
      ELSE 'UPDATE' END;
    IF destination <> home OR changes ?| ARRAY['passwordHash','email','active','roles'] THEN
      UPDATE "Session" SET "revokedAt"=now() WHERE "employeeId"=target AND "revokedAt" IS NULL;
    END IF;
  END IF;
  IF changes ? 'roles' THEN
    DELETE FROM "EmployeeRole" WHERE "employeeId"=target;
    INSERT INTO "EmployeeRole" ("employeeId",role)
      SELECT target, value::"Role" FROM jsonb_array_elements_text(changes->'roles');
  END IF;
  saved := employee_profile(target);
  event_details := jsonb_build_object('before',previous,'after',saved,
    'passwordReset',previous IS NOT NULL AND changes ? 'passwordHash');
  INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
  VALUES (destination,actor,operation,'Employee',target,event_details);
  IF destination <> home THEN
    INSERT INTO "AuditEvent" ("branchId","actorId",action,entity,"entityId",details)
    VALUES (home,actor,'TRANSFER_OUT','Employee',target,jsonb_build_object('before',previous));
  END IF;
  RETURN saved;
EXCEPTION WHEN unique_violation THEN
  RETURN '{"error":"EMAIL_EXISTS"}';
END;
$$;

COMMIT;
