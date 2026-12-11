-- Accuracy review of AI voice calls (AI Calls page in the CRM).
CREATE TYPE "VoiceCallReviewResult" AS ENUM ('CORRECT', 'INCORRECT');

ALTER TABLE "voice_calls" ADD COLUMN "reviewResult" "VoiceCallReviewResult",
ADD COLUMN "reviewNote" TEXT,
ADD COLUMN "reviewedById" TEXT,
ADD COLUMN "reviewedAt" TIMESTAMP(3);