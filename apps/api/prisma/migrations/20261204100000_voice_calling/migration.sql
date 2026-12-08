-- AI voice calling: campaigns, script versions, calls, turns, consents.
-- call_logs gains source (HUMAN/AI) and voiceCallId so bot calls appear in the agent timeline.

-- CreateEnum
CREATE TYPE "CallSource" AS ENUM ('HUMAN', 'AI');

-- CreateEnum
CREATE TYPE "VoiceCampaignType" AS ENUM ('RENEWAL', 'NEW_POLICY');

-- CreateEnum
CREATE TYPE "VoiceCallStatus" AS ENUM ('QUEUED', 'SKIPPED', 'DIALING', 'IN_PROGRESS', 'COMPLETED', 'NO_ANSWER', 'FAILED');

-- CreateEnum
CREATE TYPE "VoiceCallOutcome" AS ENUM ('PAYMENT_LINK_REQUESTED', 'CALLBACK_SCHEDULED', 'TRANSFERRED', 'OPTED_OUT', 'NOT_INTERESTED', 'ALREADY_RENEWED', 'WRONG_NUMBER', 'VERIFICATION_FAILED', 'NO_OUTCOME');

-- CreateEnum
CREATE TYPE "ConsentPurpose" AS ENUM ('SERVICE_CALLS', 'PROMOTIONAL_CALLS');

-- CreateEnum
CREATE TYPE "ConsentStatus" AS ENUM ('GRANTED', 'REVOKED');

-- DropForeignKey
ALTER TABLE "call_logs" DROP CONSTRAINT "call_logs_userId_fkey";

-- AlterTable
ALTER TABLE "call_logs" ADD COLUMN     "source" "CallSource" NOT NULL DEFAULT 'HUMAN',
ADD COLUMN     "voiceCallId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "voice_campaigns" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "VoiceCampaignType" NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "voice_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_script_versions" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "campaignType" "VoiceCampaignType" NOT NULL,
    "language" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_script_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_calls" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "campaignId" TEXT,
    "campaignType" "VoiceCampaignType" NOT NULL,
    "policyId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "agentId" TEXT,
    "scriptVersionId" TEXT,
    "status" "VoiceCallStatus" NOT NULL DEFAULT 'QUEUED',
    "outcome" "VoiceCallOutcome",
    "skipReasons" TEXT[],
    "attemptNumber" INTEGER NOT NULL DEFAULT 1,
    "daysBeforeExpiry" INTEGER,
    "language" TEXT NOT NULL DEFAULT 'en',
    "modelVersion" TEXT,
    "verifyAttempts" INTEGER NOT NULL DEFAULT 0,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "scheduledFor" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "durationSeconds" INTEGER,
    "recordingKey" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "voice_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voice_call_turns" (
    "id" TEXT NOT NULL,
    "voiceCallId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "speaker" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "toolName" TEXT,
    "safetyFlags" TEXT[],
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_call_turns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_consents" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "purpose" "ConsentPurpose" NOT NULL,
    "status" "ConsentStatus" NOT NULL,
    "source" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contact_consents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "voice_campaigns_companyId_type_isActive_idx" ON "voice_campaigns"("companyId", "type", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "voice_script_versions_companyId_campaignType_language_versi_key" ON "voice_script_versions"("companyId", "campaignType", "language", "version");

-- CreateIndex
CREATE INDEX "voice_calls_companyId_status_idx" ON "voice_calls"("companyId", "status");

-- CreateIndex
CREATE INDEX "voice_calls_contactId_answeredAt_idx" ON "voice_calls"("contactId", "answeredAt");

-- CreateIndex
CREATE INDEX "voice_calls_policyId_campaignType_createdAt_idx" ON "voice_calls"("policyId", "campaignType", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "voice_call_turns_voiceCallId_seq_key" ON "voice_call_turns"("voiceCallId", "seq");

-- CreateIndex
CREATE INDEX "contact_consents_companyId_purpose_status_idx" ON "contact_consents"("companyId", "purpose", "status");

-- CreateIndex
CREATE UNIQUE INDEX "contact_consents_contactId_purpose_key" ON "contact_consents"("contactId", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "call_logs_voiceCallId_key" ON "call_logs"("voiceCallId");

-- AddForeignKey
ALTER TABLE "call_logs" ADD CONSTRAINT "call_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "call_logs" ADD CONSTRAINT "call_logs_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_campaigns" ADD CONSTRAINT "voice_campaigns_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_script_versions" ADD CONSTRAINT "voice_script_versions_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "voice_campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_calls" ADD CONSTRAINT "voice_calls_scriptVersionId_fkey" FOREIGN KEY ("scriptVersionId") REFERENCES "voice_script_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_call_turns" ADD CONSTRAINT "voice_call_turns_voiceCallId_fkey" FOREIGN KEY ("voiceCallId") REFERENCES "voice_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_consents" ADD CONSTRAINT "contact_consents_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_consents" ADD CONSTRAINT "contact_consents_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

