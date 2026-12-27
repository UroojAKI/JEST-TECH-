import {
  Controller,
  Post,
  Body,
  Param,
  Headers,
  Req,
  Logger,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../../../../../../database/prisma.service';
import { AuditAction } from '@prisma/client';
import { Public } from '../../../../../auth/decorators/public.decorator';
import * as crypto from 'crypto';

@Public()
@Controller('webhooks')
export class WebhookGatewayController {
  private readonly logger = new Logger(WebhookGatewayController.name);

  constructor(
    private readonly eventEmitter: EventEmitter2,
    private readonly prisma: PrismaService,
  ) {}

  @Post(':provider')
  async handleWebhook(
    @Param('provider') provider: string,
    @Body() payload: any,
    @Headers() headers: Record<string, string>,
    @Req() req?: { rawBody?: Buffer },
  ) {
    if (provider !== 'razorpay') {
      throw new BadRequestException(`Unsupported webhook provider: ${provider}`);
    }
    this.logger.log(`Received webhook from provider: ${provider}`);

    // 1. Extract Provider Event ID for Idempotency
    const providerEventId = this.extractEventId(provider, payload, headers);

    if (!providerEventId) {
      throw new BadRequestException(
        'Missing provider event ID for idempotency',
      );
    }

    // 2. Validate Cryptographic Webhook Signature
    await this.validateSignature(
      provider,
      payload,
      headers,
      providerEventId,
      req?.rawBody,
    );

    // Timestamp replay protection for Razorpay
    if (provider === 'razorpay') {
      const razorpayTimestamp = headers['x-razorpay-timestamp'];
      if (razorpayTimestamp) {
        if (!/^\d+$/.test(razorpayTimestamp)) {
          throw new UnauthorizedException('Invalid webhook timestamp');
        }
        const webhookTime = Number(razorpayTimestamp) * 1000; // convert seconds to ms
        const now = Date.now();
        const MAX_AGE_MS = 5 * 60 * 1000; // 5 minutes
        if (Math.abs(now - webhookTime) > MAX_AGE_MS) {
          this.logger.warn(
            `[SECURITY] Webhook replay detected: timestamp too old or in future. provider=${provider}, age=${Math.abs(now - webhookTime)}ms`,
          );
          throw new UnauthorizedException(
            'Webhook timestamp out of acceptable range (replay protection)',
          );
        }
      }
    }

    // 3. Compute incoming payload SHA-256 hash for strict 3-case semantics
    const payloadString =
      typeof payload === 'string' ? payload : JSON.stringify(payload);
    const currentHash = crypto
      .createHash('sha256')
      .update(payloadString)
      .digest('hex');

    const eventType = this.extractEventType(provider, payload);

    // 4. F-05 FIX: Atomic claim-first webhook inbox BEFORE emitting business events.
    //    PostgreSQL's unique constraint on providerEventId guarantees at most one
    //    concurrent request can win the claim and dispatch downstream financial handlers.
    const handleExistingEvent = async (existingLog: any) => {
      const existingPayloadString =
        typeof existingLog.payload === 'string'
          ? existingLog.payload
          : JSON.stringify(existingLog.payload || {});
      const existingHash = crypto
        .createHash('sha256')
        .update(existingPayloadString)
        .digest('hex');

      if (existingLog.payload && existingHash !== currentHash) {
        // Case C: Same event ID but different payload -> 409 Conflict + Security Alert
        this.logger.error(
          `[Webhook] Case C: PAYMENT_TRANSACTION_CONFLICT for ${providerEventId}. Hash mismatch!`,
        );
        try {
          await this.prisma.auditLog.create({
            data: {
              action: AuditAction.REJECT,
              entity: 'WEBHOOK',
              entityId: providerEventId,
              module: 'INTEGRATIONS',
              performedById: 'SYSTEM_WEBHOOK_GATEWAY',
              oldValue: { hash: existingHash },
              newValue: { hash: currentHash, provider },
            },
          });
        } catch {
          // Log failure should not mask conflict error
        }
        throw new ConflictException(
          `PAYMENT_TRANSACTION_CONFLICT: Webhook event ID ${providerEventId} re-used with conflicting payload.`,
        );
      }

      if (existingLog.status === 'FAILED' && typeof this.prisma.webhookAuditLog.updateMany === 'function') {
        const reclaimed = await this.prisma.webhookAuditLog.updateMany({
          where: { providerEventId, status: 'FAILED' },
          data: { status: 'PROCESSING', errorMessage: null },
        });
        if (reclaimed.count === 1) {
          return 'CLAIMED';
        }
      }

      this.logger.log(
        `[Webhook] Case B: Duplicate received for ${providerEventId} (status=${existingLog.status}). Idempotent 200 returned.`,
      );
      return {
        status: 'ignored',
        reason: existingLog.status === 'PROCESSING' ? 'in_progress' : 'already_processed',
        idempotent: true,
      };
    };

    let claimed = false;
    try {
      await this.prisma.webhookAuditLog.create({
        data: {
          provider,
          providerEventId,
          eventType,
          payload: payloadString,
          status: 'PROCESSING',
        },
      });
      claimed = true;
    } catch (claimErr: any) {
      const isUniqueViolation =
        claimErr?.code === 'P2002' ||
        String(claimErr?.message || '').toLowerCase().includes('unique');
      if (!isUniqueViolation) {
        throw claimErr;
      }
      const existingLog = await this.prisma.webhookAuditLog.findUnique({
        where: { providerEventId },
      });
      if (!existingLog) {
        throw new ConflictException(
          `Webhook event ID ${providerEventId} conflicted during claim.`,
        );
      }
      const outcome = await handleExistingEvent(existingLog);
      if (outcome !== 'CLAIMED') {
        return outcome;
      }
      claimed = true;
    }

    // 5. Emit Event for Business Modules asynchronously (only reached by the single claim winner)
    const eventName = `integration.webhook.${provider}.${eventType}`;
    try {
      if (typeof this.eventEmitter.emitAsync === 'function') {
        const results = await this.eventEmitter.emitAsync(eventName, payload);
        const failure = results?.find(
          (r: any) => r && typeof r === 'object' && r.reconciled === false && r.error,
        );
        if (failure) {
          throw new Error(failure.error);
        }
      } else {
        this.eventEmitter.emit(eventName, payload);
      }

      if (claimed && typeof this.prisma.webhookAuditLog.update === 'function') {
        await this.prisma.webhookAuditLog.update({
          where: { providerEventId },
          data: { status: 'PROCESSED', errorMessage: null },
        });
      }

      return { status: 'success' };
    } catch (dispatchErr: any) {
      if (claimed && typeof this.prisma.webhookAuditLog.update === 'function') {
        try {
          await this.prisma.webhookAuditLog.update({
            where: { providerEventId },
            data: { status: 'FAILED', errorMessage: dispatchErr.message },
          });
        } catch {
          // Do not mask the primary dispatch error
        }
      }
      this.logger.error(
        `[Webhook] Processing failed for ${providerEventId}: ${dispatchErr.message}`,
        dispatchErr.stack,
      );
      throw new InternalServerErrorException(
        `Webhook reconciliation processing failed: ${dispatchErr.message}`,
      );
    }
  }

  private extractEventId(
    provider: string,
    payload: any,
    headers: any,
  ): string | null {
    switch (provider) {
      case 'razorpay':
        return headers['x-razorpay-event-id'] || payload.id;
      case 'twilio':
        return payload.MessageSid;
      default:
        return payload.id || headers['x-webhook-id'] || null;
    }
  }

  private extractEventType(provider: string, payload: any): string {
    switch (provider) {
      case 'razorpay':
        return payload.event; // e.g., 'payment.captured'
      case 'twilio':
        return payload.MessageStatus; // e.g., 'delivered'
      default:
        return payload.type || 'unknown';
    }
  }

  private async validateSignature(
    provider: string,
    payload: any,
    headers: any,
    providerEventId: string | null,
    rawBody?: Buffer,
  ): Promise<void> {
    const signature =
      headers['x-razorpay-signature'] ||
      headers['x-twilio-signature'] ||
      headers['x-webhook-signature'];

    if (provider === 'razorpay') {
      const razorpaySecret = process.env.RAZORPAY_WEBHOOK_SECRET;
      if (!razorpaySecret) {
        this.logger.error(
          '[SECURITY] RAZORPAY_WEBHOOK_SECRET is not configured. Rejecting webhook.',
        );
        throw new UnauthorizedException('Webhook provider not configured');
      }

      if (!signature) {
        throw new UnauthorizedException('Missing x-razorpay-signature header');
      }

      const rawPayload = rawBody
        ? rawBody.toString('utf8')
        : typeof payload === 'string'
          ? payload
          : JSON.stringify(payload || {});
      const expectedSignature = crypto
        .createHmac('sha256', razorpaySecret)
        .update(rawPayload)
        .digest('hex');

      // Secure constant-time string comparison
      if (
        signature.length !== expectedSignature.length ||
        !crypto.timingSafeEqual(
          Buffer.from(signature),
          Buffer.from(expectedSignature),
        )
      ) {
        this.logger.error(
          `[SECURITY] Invalid webhook signature from provider=${provider}. Rejecting.`,
        );
        // Log security event to audit log
        try {
          await this.prisma.auditLog.create({
            data: {
              action: AuditAction.REJECT,
              entity: 'WEBHOOK_SIGNATURE',
              entityId: providerEventId || 'UNKNOWN',
              module: 'SECURITY',
              performedById: 'SYSTEM_WEBHOOK_GATEWAY',
              newValue: { provider, reason: 'INVALID_SIGNATURE' },
            },
          });
        } catch {
          /* non-fatal */
        }
        throw new UnauthorizedException('Invalid webhook signature');
      }
    } else {
      throw new UnauthorizedException(`Unsupported webhook provider: ${provider}`);
    }
  }
}
