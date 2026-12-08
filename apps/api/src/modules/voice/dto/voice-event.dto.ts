import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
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

export enum VoiceEventType {
  CALL_ANSWERED = 'CALL_ANSWERED',
  CALL_NOT_ANSWERED = 'CALL_NOT_ANSWERED',
  CALL_FAILED = 'CALL_FAILED',
  CALL_ENDED = 'CALL_ENDED',
}

export class VoiceTurnDto {
  @IsInt()
  @Min(0)
  seq: number;

  @IsIn(['BOT', 'CUSTOMER'])
  speaker: 'BOT' | 'CUSTOMER';

  @IsString()
  @MaxLength(2000)
  text: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  toolName?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  safetyFlags?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  latencyMs?: number;
}

export class VoiceEventDto {
  @IsEnum(VoiceEventType)
  type: VoiceEventType;

  @IsOptional()
  @IsEnum(VoiceCallOutcome)
  outcome?: VoiceCallOutcome;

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
  @MaxLength(300)
  recordingKey?: string;

  /** Failure reason, transfer reason, etc. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;

  /** Customer's requested callback time, in their own words. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  callbackWhen?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(300)
  @ValidateNested({ each: true })
  @Type(() => VoiceTurnDto)
  turns?: VoiceTurnDto[];
}

export class VoiceVerifyDto {
  @IsOptional()
  @Matches(/^(19|20)\d{2}$/)
  yearOfBirth?: string;

  @IsOptional()
  @Matches(/^[0-9A-Za-z]{4}$/)
  vehicleLast4?: string;
}

/** The voice agent finds the renewal call Exotel connected it to. */
export class VoiceLookupDto {
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  providerCallId: string;

  /** Numbers on the stream (Exotel's from/to): used only if the CallSid is not stored yet. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @Matches(/^\+?[0-9]{6,15}$/, { each: true })
  phones?: string[];
}
