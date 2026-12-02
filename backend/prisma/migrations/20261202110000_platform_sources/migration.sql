ALTER TABLE "asr_jobs" ADD COLUMN "source_key" VARCHAR(255);
ALTER TABLE "asr_jobs" ADD COLUMN "normalized_path" VARCHAR(255);
CREATE UNIQUE INDEX "asr_jobs_meeting_source_key_key" ON "asr_jobs"("meeting_id", "source_key");
