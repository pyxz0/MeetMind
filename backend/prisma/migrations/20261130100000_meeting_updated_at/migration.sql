-- Regeneration uses this timestamp to recover a stale PROCESSING claim.
ALTER TABLE "meetings"
ADD COLUMN "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
