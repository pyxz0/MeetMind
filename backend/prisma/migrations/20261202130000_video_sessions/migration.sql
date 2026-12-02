CREATE TABLE "video_sessions" (
  "id" UUID NOT NULL,
  "meeting_id" INTEGER NOT NULL,
  "user_id" INTEGER NOT NULL,
  "rtc_user_id" VARCHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "checked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ticket_expires_at" TIMESTAMPTZ(3) NOT NULL,
  "end_requested_at" TIMESTAMPTZ(3),
  "ended_at" TIMESTAMPTZ(3),
  CONSTRAINT "video_sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "video_sessions_rtc_user_id_key" ON "video_sessions"("rtc_user_id");
CREATE INDEX "video_sessions_meeting_id_ended_at_end_requested_at_idx" ON "video_sessions"("meeting_id", "ended_at", "end_requested_at");
CREATE INDEX "video_sessions_ended_at_checked_at_idx" ON "video_sessions"("ended_at", "checked_at");
CREATE INDEX "video_sessions_user_id_created_at_idx" ON "video_sessions"("user_id", "created_at");
