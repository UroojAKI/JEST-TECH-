CREATE TABLE IF NOT EXISTS "karnataka_pincode_masters" (
    "id" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'Karnataka',
    "taluk" TEXT,
    "officeNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "division" TEXT,
    "region" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "karnataka_pincode_masters_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "karnataka_pincode_masters_pincode_key" ON "karnataka_pincode_masters"("pincode");
CREATE INDEX IF NOT EXISTS "karnataka_pincode_masters_pincode_idx" ON "karnataka_pincode_masters"("pincode");
CREATE INDEX IF NOT EXISTS "karnataka_pincode_masters_district_idx" ON "karnataka_pincode_masters"("district");
CREATE INDEX IF NOT EXISTS "karnataka_pincode_masters_city_idx" ON "karnataka_pincode_masters"("city");
