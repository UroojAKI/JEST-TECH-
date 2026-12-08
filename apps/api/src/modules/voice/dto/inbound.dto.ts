import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { VoiceCallOutcome } from '@prisma/client';
import { VoiceTurnDto } from './voice-event.dto';

export const HELPLINE_LANGUAGES = ['en', 'hi', 'hinglish', 'kn', 'ta'] as const;

/** A customer has called the helpline. */
export class StartInboundCallDto {
  /** The caller's number as the phone line gives it (any format; matched on its last 10 digits). */
  @IsString()
  @Matches(/^\+?[0-9 ()-]{6,20}$/)
  callerPhone: string;

  @IsIn(HELPLINE_LANGUAGES as unknown as string[])
  language: string;
}

export class BookAppointmentDto {
  /** India time, e.g. 2026-12-08T11:30 */
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  when: string;

  @IsIn(['PHONE', 'OFFICE_VISIT'])
  mode: 'PHONE' | 'OFFICE_VISIT';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  purpose?: string;
}

export const COMPLAINT_CATEGORIES = ['SERVICE', 'CLAIM', 'POLICY', 'PAYMENT', 'OTHER'] as const;

export class RegisterComplaintDto {
  @IsString()
  @MaxLength(300)
  summary: string;

  @IsIn(COMPLAINT_CATEGORIES as unknown as string[])
  category: string;
}

export class ScheduleCallbackDto {
  /** When the customer wants the call, in their own words ("tomorrow evening"). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  when?: string;
}

/** Something the bot did on the call, as listed in the end-of-call event. */
export class InboundActionDto {
  @IsString()
  @MaxLength(40)
  type: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  when?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  mode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  reference?: string;
}

export class InboundVoiceEventDto {
  @IsIn(['CALL_ANSWERED', 'VERIFIED', 'CALL_ENDED'])
  type: 'CALL_ANSWERED' | 'VERIFIED' | 'CALL_ENDED';

  @IsOptional()
  @IsIn(['INBOUND'])
  direction?: 'INBOUND';

  @IsOptional()
  @IsEnum(VoiceCallOutcome)
  outcome?: VoiceCallOutcome;

  /** The bot's view; the CRM's own record of verification is what counts. */
  @IsOptional()
  @IsBoolean()
  verified?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  durationSeconds?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  modelVersion?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => InboundActionDto)
  actions?: InboundActionDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => VoiceTurnDto)
  turns?: VoiceTurnDto[];
}
