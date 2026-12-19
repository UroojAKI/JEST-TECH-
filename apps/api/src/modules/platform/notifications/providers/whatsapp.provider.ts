import { Injectable, Logger } from '@nestjs/common';
import {
  NotificationChannelProvider,
  SendNotificationPayload,
  NotificationProviderResult,
} from './notification-provider.interface';

@Injectable()
export class WhatsAppProvider implements NotificationChannelProvider {
  readonly channelName = 'WHATSAPP';
  private readonly logger = new Logger(WhatsAppProvider.name);

  async send(
    payload: SendNotificationPayload,
  ): Promise<NotificationProviderResult> {
    const isConfigured = Boolean(
      process.env.WHATSAPP_API_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID,
    );

    if (!isConfigured) {
      this.logger.warn(
        `[WhatsAppProvider] Outbound WhatsApp Business API not configured. Dropping message to ${payload.to}.`,
      );
      return {
        success: false,
        status: 'NOT_CONFIGURED',
        failureReason:
          'WhatsApp Business API credentials not configured in environment',
      };
    }

    // R-13 FIX: Do NOT report SENT without an actual Meta WhatsApp Cloud API invocation.
    this.logger.warn(
      `[WhatsAppProvider] WhatsApp credentials are present, but outbound Cloud API HTTP transport is not implemented yet. Refusing to report SENT for ${payload.to}.`,
    );
    return {
      success: false,
      status: 'NOT_CONFIGURED',
      failureReason:
        'WhatsApp Cloud API HTTP transport is not implemented yet; message was not sent',
    };
  }
}
