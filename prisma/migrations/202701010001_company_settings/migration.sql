BEGIN;

-- Global profile changes, like the product catalog, belong to no single branch.
ALTER TABLE "AuditEvent" DROP CONSTRAINT "audit_scope";
ALTER TABLE "AuditEvent" ADD CONSTRAINT "audit_scope"
  CHECK (("branchId" IS NULL) = (entity IN ('Category','Supplier','Product','CompanySettings')));

-- Each invoice references the revision that was current at checkout.
CREATE TABLE "CompanySettings" (
  id serial PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  phone text NOT NULL DEFAULT '' CHECK (length(phone)<=32),
  address text NOT NULL DEFAULT '' CHECK (length(address)<=180),
  footer text NOT NULL DEFAULT '' CHECK (length(footer)<=240),
  accent text NOT NULL DEFAULT '#077759' CHECK (accent IN ('#077759','#235198','#7A3D75','#90451B')),
  "showSeller" boolean NOT NULL DEFAULT true
);
INSERT INTO "CompanySettings" (name) VALUES ('BranchFlow');

ALTER TABLE "Sale" ADD COLUMN "settingsId" int REFERENCES "CompanySettings"(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE FUNCTION stamp_invoice_settings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT id INTO STRICT NEW."settingsId" FROM "CompanySettings" ORDER BY id DESC LIMIT 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_settings BEFORE INSERT ON "Sale"
  FOR EACH ROW EXECUTE FUNCTION stamp_invoice_settings();

ALTER FUNCTION invoice_details(int) RENAME TO invoice_before_settings;
CREATE FUNCTION invoice_details(target int) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT invoice_before_settings(target) || CASE WHEN c.id IS NULL THEN '{}'::jsonb
    ELSE jsonb_build_object('company',to_jsonb(c)) END
  FROM "Sale" s LEFT JOIN "CompanySettings" c ON c.id=s."settingsId" WHERE s.id=target
$$;

CREATE FUNCTION change_company(actor int, expected int, settings jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  previous "CompanySettings"%ROWTYPE;
  saved "CompanySettings"%ROWTYPE;
BEGIN
  PERFORM id FROM "Employee" WHERE id=actor AND active FOR SHARE;
  IF NOT is_active_operations(actor) THEN RETURN '{"error":"FORBIDDEN"}'; END IF;
  LOCK TABLE "CompanySettings" IN SHARE ROW EXCLUSIVE MODE;
  SELECT * INTO STRICT previous FROM "CompanySettings" ORDER BY id DESC LIMIT 1;
  IF to_jsonb(previous)-'id'=settings THEN RETURN to_jsonb(previous); END IF;
  IF previous.id IS DISTINCT FROM expected THEN RETURN '{"error":"SETTINGS_CHANGED"}'; END IF;
  INSERT INTO "CompanySettings" (name,phone,address,footer,accent,"showSeller")
    VALUES (settings->>'name',settings->>'phone',settings->>'address',settings->>'footer',
      settings->>'accent',(settings->>'showSeller')::boolean) RETURNING * INTO saved;
  INSERT INTO "AuditEvent" ("actorId",action,entity,"entityId",details)
    VALUES (actor,'UPDATE','CompanySettings',saved.id,jsonb_build_object('before',to_jsonb(previous),'after',to_jsonb(saved)));
  RETURN to_jsonb(saved);
END;
$$;
COMMIT;
