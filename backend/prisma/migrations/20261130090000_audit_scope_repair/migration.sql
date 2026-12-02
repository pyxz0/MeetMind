-- Preserve the old attribution for restricted offline investigation.
-- This table is deliberately not exposed through the company audit API.
CREATE TABLE "audit_scope_repairs" (
  "audit_id" INTEGER PRIMARY KEY,
  "previous_tenant_id" UUID,
  "resolved_tenant_id" UUID,
  "reason" TEXT NOT NULL,
  "repaired_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO "audit_scope_repairs" ("audit_id", "previous_tenant_id", "resolved_tenant_id", "reason")
SELECT a.id, a.tenant_id,
  CASE WHEN a.resource_type = 'meeting' THEN m.tenant_id
       WHEN a.resource_type = 'tenant' THEN t.id
       WHEN a.resource_type = 'asr_job' THEN j.tenant_id
       ELSE NULL END,
  CASE WHEN m.id IS NOT NULL OR t.id IS NOT NULL OR j.id IS NOT NULL
       THEN 'resource_verified' ELSE 'account_or_unresolved' END
FROM audit_logs a
LEFT JOIN meetings m ON a.resource_type = 'meeting' AND a.resource_id = m.id::text
LEFT JOIN tenants t ON a.resource_type = 'tenant' AND a.resource_id = t.id::text
LEFT JOIN asr_jobs j ON a.resource_type = 'asr_job' AND a.resource_id = j.id::text;

UPDATE audit_logs a SET tenant_id = r.resolved_tenant_id
FROM audit_scope_repairs r WHERE a.id = r.audit_id;

-- Old personal-space invitations must never grant a second membership.
UPDATE tenant_invites SET expires_at = LEAST(expires_at, now())
WHERE tenant_id IN (SELECT id FROM tenants WHERE type = 'PERSONAL');
