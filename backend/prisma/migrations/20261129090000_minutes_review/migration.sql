ALTER TABLE "meetings" ADD COLUMN "minutes_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "minutes_confirmed_at" TIMESTAMPTZ(3),
  ADD COLUMN "minutes_confirmed_by" VARCHAR(80);
ALTER TABLE "meeting_decisions" ADD COLUMN "evidence" JSONB;
ALTER TABLE "meeting_todos" ADD COLUMN "evidence" JSONB;

CREATE TABLE "meeting_minutes_revisions" (
  "id" SERIAL PRIMARY KEY,
  "meeting_id" INTEGER NOT NULL REFERENCES "meetings"("id") ON DELETE CASCADE,
  "version" INTEGER NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "snapshot" JSONB NOT NULL,
  "actor_id" INTEGER REFERENCES "users"("id") ON DELETE SET NULL,
  "actor_name" VARCHAR(80) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "meeting_minutes_revisions_meeting_id_version_key" UNIQUE ("meeting_id", "version")
);
CREATE INDEX "meetings_tenant_id_minutes_confirmed_at_status_idx"
  ON "meetings"("tenant_id", "minutes_confirmed_at", "status");
