DO $$ BEGIN
    CREATE TYPE "CustomerEditRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "customer_edit_requests" (
    "id" TEXT NOT NULL,
    "requestCode" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "affectedSections" TEXT[],
    "previousValues" JSONB NOT NULL,
    "proposedValues" JSONB NOT NULL,
    "changedFields" JSONB NOT NULL,
    "status" "CustomerEditRequestStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_edit_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "customer_edit_requests_requestCode_key" ON "customer_edit_requests"("requestCode");
CREATE INDEX IF NOT EXISTS "customer_edit_requests_companyId_status_idx" ON "customer_edit_requests"("companyId", "status");
CREATE INDEX IF NOT EXISTS "customer_edit_requests_customerId_idx" ON "customer_edit_requests"("customerId");
CREATE INDEX IF NOT EXISTS "customer_edit_requests_requestedById_idx" ON "customer_edit_requests"("requestedById");
CREATE INDEX IF NOT EXISTS "customer_edit_requests_createdAt_idx" ON "customer_edit_requests"("createdAt");

DO $$ BEGIN
    ALTER TABLE "customer_edit_requests" ADD CONSTRAINT "customer_edit_requests_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    ALTER TABLE "customer_edit_requests" ADD CONSTRAINT "customer_edit_requests_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    ALTER TABLE "customer_edit_requests" ADD CONSTRAINT "customer_edit_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    ALTER TABLE "customer_edit_requests" ADD CONSTRAINT "customer_edit_requests_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;
