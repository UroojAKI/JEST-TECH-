import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VoiceCallReviewResult } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

/** A person's verdict on an AI call (AI Calls page). A note is required when it was wrong. */
export class VoiceCallReviewDto {
  @ApiProperty({ enum: VoiceCallReviewResult })
  @IsEnum(VoiceCallReviewResult)
  result!: VoiceCallReviewResult;

  @ApiPropertyOptional({ description: 'What the bot got right or wrong', maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}
