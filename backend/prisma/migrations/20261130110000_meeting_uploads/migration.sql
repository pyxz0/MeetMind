ALTER TABLE "asr_jobs" ADD COLUMN "meeting_id" INTEGER;
CREATE INDEX "asr_jobs_meeting_id_idx" ON "asr_jobs"("meeting_id");
ALTER TABLE "asr_jobs" ADD CONSTRAINT "asr_jobs_meeting_id_fkey"
  FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
