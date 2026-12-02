ALTER TABLE "meetings" ADD COLUMN "agenda" TEXT NOT NULL DEFAULT '';
CREATE TABLE "meeting_templates" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "user_id" INTEGER NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "title" VARCHAR(200) NOT NULL,
  "agenda" TEXT NOT NULL DEFAULT '',
  "leader_ids" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "member_ids" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "meeting_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "meeting_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "meeting_templates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "meeting_templates_tenant_id_user_id_idx" ON "meeting_templates"("tenant_id", "user_id");
