ALTER TABLE "asr_jobs"
  ADD COLUMN "auto_generate" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "source_audio" VARCHAR(255),
  ADD COLUMN "base_content" TEXT,
  ADD COLUMN "generation_id" INTEGER;
CREATE UNIQUE INDEX "asr_jobs_meeting_source_audio_key" ON "asr_jobs" ("meeting_id", "source_audio");
