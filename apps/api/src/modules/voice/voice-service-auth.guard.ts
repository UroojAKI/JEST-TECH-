import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { voiceServiceSecret } from './voice.constants';
import { verifyVoiceRequest } from './voice-signature';

/**
 * Authenticates the voice worker (service-to-service, not a user login).
 * Fails closed: if VOICE_SERVICE_SECRET is missing or too short, every request is rejected.
 */
@Injectable()
export class VoiceServiceAuthGuard implements CanActivate {
  private readonly logger = new Logger(VoiceServiceAuthGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const secret = voiceServiceSecret();
    if (!secret) {
      this.logger.error('VOICE_SERVICE_SECRET is not configured (min 32 chars); rejecting voice request');
      throw new UnauthorizedException('Voice service authentication is not configured');
    }

    const raw: Buffer | undefined = req.rawBody;
    const ok = verifyVoiceRequest({
      secret,
      timestamp: req.headers['x-voice-timestamp'],
      signature: req.headers['x-voice-signature'],
      method: req.method,
      path: req.originalUrl ?? req.url,
      body: raw ? raw.toString('utf8') : '',
    });
    if (!ok) {
      this.logger.warn(`[SECURITY] Rejected voice request with invalid signature: ${req.method} ${req.originalUrl}`);
      throw new UnauthorizedException('Invalid voice service signature');
    }
    return true;
  }
}
