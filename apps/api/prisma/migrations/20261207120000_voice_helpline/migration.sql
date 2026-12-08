-- AI helpline: customers call in and the voice bot answers.
-- A helpline call has no campaign and no single policy, and an unknown caller has no contact,
-- so those columns become optional. Existing (outbound) rows are unchanged: direction defaults to OUTBOUND.
-- Appointments, complaints and call backs from the helpline are stored as tasks (no new tables).

-- CreateEnum
CREATE TYPE "VoiceCallDirection" AS ENUM ('OUTBOUND', 'INBOUND');

-- AlterEnum (PostgreSQL 12+ allows several ADD VALUE in one migration)
ALTER TYPE "VoiceCallOutcome" ADD VALUE 'APPOINTMENT_BOOKED';
ALTER TYPE "VoiceCallOutcome" ADD VALUE 'COMPLAINT_REGISTERED';
ALTER TYPE "VoiceCallOutcome" ADD VALUE 'RESOLVED';

-- AlterTable
ALTER TABLE "voice_calls" ADD COLUMN     "callerPhone" TEXT,
ADD COLUMN     "direction" "VoiceCallDirection" NOT NULL DEFAULT 'OUTBOUND',
ALTER COLUMN "campaignType" DROP NOT NULL,
ALTER COLUMN "policyId" DROP NOT NULL,
ALTER COLUMN "contactId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "voice_calls_companyId_direction_createdAt_idx" ON "voice_calls"("companyId", "direction", "createdAt");
