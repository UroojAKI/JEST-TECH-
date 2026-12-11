-- Exotel telephony: the provider's call id (CallSid) on each voice call.
ALTER TABLE "voice_calls" ADD COLUMN "providerCallId" TEXT;
CREATE UNIQUE INDEX "voice_calls_providerCallId_key" ON "voice_calls"("providerCallId");
