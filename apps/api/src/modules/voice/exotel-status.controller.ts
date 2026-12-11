import { Body, Controller, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import { Public } from '../auth/decorators/public.decorator';
import { ExotelStatus, ExotelStatusService } from './exotel-status.service';
import { exotelCallbackToken } from './telephony/exotel-telephony';

/**
 * Exotel's StatusCallback for renewal calls. Exotel does not sign its callbacks, so the URL
 * carries a secret (EXOTEL_CALLBACK_TOKEN); a wrong or missing token looks like a missing page.
 * Always answers 200 to a valid token (Exotel retries other answers).
 */
@ApiExcludeController()
@Public()
@Controller('voice/exotel')
export class ExotelStatusController {
  constructor(private readonly status: ExotelStatusService) {}

  @Post('status/:token')
  @HttpCode(200)
  report(@Param('token') token: string, @Body() body: ExotelStatus) {
    const expected = exotelCallbackToken();
    if (!expected || !sameSecret(token, expected)) throw new NotFoundException();
    return this.status.handle(body ?? {});
  }
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
