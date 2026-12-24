import { Injectable, Logger } from '@nestjs/common';
import {
  NotificationChannelProvider,
  SendNotificationPayload,
  NotificationProviderResult,
} from './notification-provider.interface';

@Injectable()
export class SmsProvider implements NotificationChannelProvider {
  readonly channelName = 'SMS';
  private readonly logger = new Logger(SmsProvider.name);

  async send(
    payload: SendNotificationPayload,
  ): Promise<NotificationProviderResult> {
    const isConfigured = Boolean(
      (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) ||
      process.env.MSG91_AUTH_KEY,
    );

    if (!isConfigured) {
      this.logger.warn(
        `[SmsProvider] Outbound SMS gateway not configured. Dropping message to ${payload.to}.`,
      );
      return {
        success: false,
        status: 'NOT_CONFIGURED',
        failureReason: 'SMS provider credentials not configured in environment',
      };
    }

    // R-13 FIX: Do NOT report SENT without an actual HTTP gateway invocation.
    // Neither Twilio nor MSG91 HTTP transport is implemented in this adapter yet.
    this.logger.warn(
      `[SmsProvider] SMS credentials are present, but outbound HTTP transport (Twilio/MSG91) is not implemented yet. Refusing to report SENT for ${payload.to}.`,
    );
    return {
      success: false,
      status: 'NOT_CONFIGURED',
      failureReason:
        'SMS HTTP transport (Twilio/MSG91) is not implemented yet; message was not sent',
    };
  }
}
