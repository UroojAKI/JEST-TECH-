-- Additive migration for R-32: Postal notice business-level traceability and history.
-- Intentionally excludes any pre-existing unrelated schema drift.

-- CreateEnum
CREATE TYPE "public"."PostalNoticeDispatchStatus" AS ENUM (
  'GENERATED_NOT_DISPATCHED',
  'QUEUED_FOR_PRINT',
  'PRINTED',
  'DISPATCHED',
  'DELIVERED',
  'RETURNED',
  'CANCELLED'
);

-- CreateEnum
CREATE TYPE "public"."PostalNoticeEventType" AS ENUM (
  'GENERATED',
  'REGENERATED',
  'PREVIEWED',
  'DOWNLOADED',
  'PRINTED',
  'DISPATCHED',
  'DELIVERED',
  'RETURNED',
  'CANCELLED'
);

-- CreateTable
CREATE TABLE "public"."postal_notices" (
  "id" TEXT NOT NULL,
  "companyId" TEXT,
  "policyId" TEXT NOT NULL,
  "renewalCycle" INTEGER NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "supersedesNoticeId" TEXT,
  "documentId" TEXT,
  "storageKey" TEXT NOT NULL,
  "storageProvider" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "fileSize" INTEGER NOT NULL,
  "documentHash" TEXT NOT NULL,
  "templateVersion" TEXT NOT NULL,
  "customerSnapshot" JSONB NOT NULL,
  "addressSnapshot" JSONB NOT NULL,
  "addressSource" TEXT NOT NULL,
  "addressVerified" BOOLEAN NOT NULL DEFAULT false,
  "generatedById" TEXT NOT NULL,
  "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dispatchStatus" "public"."PostalNoticeDispatchStatus" NOT NULL DEFAULT 'GENERATED_NOT_DISPATCHED',
  "dispatchedAt" TIMESTAMP(3),
  "dispatchedById" TEXT,
  "dispatchChannel" TEXT,
  "dispatchReference" TEXT,
  "previewCount" INTEGER NOT NULL DEFAULT 0,
  "downloadCount" INTEGER NOT NULL DEFAULT 0,
  "printCount" INTEGER NOT NULL DEFAULT 0,
  "lastAccessedAt" TIMESTAMP(3),
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "postal_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."postal_notice_events" (
  "id" TEXT NOT NULL,
  "postalNoticeId" TEXT NOT NULL,
  "eventType" "public"."PostalNoticeEventType" NOT NULL,
  "actorId" TEXT NOT NULL,
  "ipAddress" TEXT,
  "notes" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "postal_notice_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "postal_notices_companyId_policyId_idx" ON "public"."postal_notices"("companyId", "policyId");
CREATE INDEX "postal_notices_dispatchStatus_idx" ON "public"."postal_notices"("dispatchStatus");
CREATE INDEX "postal_notices_documentHash_idx" ON "public"."postal_notices"("documentHash");
CREATE INDEX "postal_notices_supersedesNoticeId_idx" ON "public"."postal_notices"("supersedesNoticeId");
CREATE UNIQUE INDEX "postal_notices_policyId_renewalCycle_version_key" ON "public"."postal_notices"("policyId", "renewalCycle", "version");
CREATE INDEX "postal_notice_events_postalNoticeId_createdAt_idx" ON "public"."postal_notice_events"("postalNoticeId", "createdAt");
CREATE INDEX "postal_notice_events_actorId_idx" ON "public"."postal_notice_events"("actorId");

-- AddForeignKey
ALTER TABLE "public"."postal_notices" ADD CONSTRAINT "postal_notices_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "public"."policies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."postal_notices" ADD CONSTRAINT "postal_notices_supersedesNoticeId_fkey" FOREIGN KEY ("supersedesNoticeId") REFERENCES "public"."postal_notices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public"."postal_notices" ADD CONSTRAINT "postal_notices_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "public"."documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public"."postal_notices" ADD CONSTRAINT "postal_notices_generatedById_fkey" FOREIGN KEY ("generatedById") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "public"."postal_notices" ADD CONSTRAINT "postal_notices_dispatchedById_fkey" FOREIGN KEY ("dispatchedById") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public"."postal_notice_events" ADD CONSTRAINT "postal_notice_events_postalNoticeId_fkey" FOREIGN KEY ("postalNoticeId") REFERENCES "public"."postal_notices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."postal_notice_events" ADD CONSTRAINT "postal_notice_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
