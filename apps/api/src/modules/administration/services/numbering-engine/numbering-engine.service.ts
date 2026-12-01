import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { Prisma } from '@prisma/client';

@Injectable()
export class NumberingEngineService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Generates the next number for a given entity type (e.g. POLICY, CLAIM, INSPECTION, VEHICLE)
   * Uses an atomic update to guarantee no duplicates even under concurrent load.
   * Supports an optional transaction client `tx` so sequence increment is part of the caller's transaction.
   */
  async generateNext(
    entityType: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    const client = tx || this.prisma;
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1; // 1-12

    let formatConfig = await client.numberingFormat.findUnique({
      where: { entityType },
    });

    if (!formatConfig) {
      const DEFAULT_FORMATS: Record<
        string,
        { prefix: string; format: string; padding: number }
      > = {
        POLICY: {
          prefix: 'POL',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        CLAIM: {
          prefix: 'CLM',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        PROPOSAL: {
          prefix: 'PROP',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        ENDORSEMENT: {
          prefix: 'END',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        INSPECTION: {
          prefix: 'INS',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        QUOTATION: {
          prefix: 'QT',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        CONTACT: {
          prefix: 'CONT',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        LEAD: {
          prefix: 'LEAD',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        VEHICLE: {
          prefix: 'VEH',
          format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
          padding: 6,
        },
        MOTOR_CASE: {
          prefix: 'MQC',
          format: '{PREFIX}-{YYYY}-{SEQUENCE}',
          padding: 5,
        },
        HEALTH_CASE: {
          prefix: 'HQC',
          format: '{PREFIX}-{YYYY}-{SEQUENCE}',
          padding: 5,
        },
        LIFE_CASE: {
          prefix: 'LQC',
          format: '{PREFIX}-{YYYY}-{SEQUENCE}',
          padding: 5,
        },
        LOAN_CASE: {
          prefix: 'LN',
          format: '{PREFIX}-{YYYY}-{SEQUENCE}',
          padding: 5,
        },
      };

      const defaultCfg = DEFAULT_FORMATS[entityType.toUpperCase()] || {
        prefix: entityType.slice(0, 4).toUpperCase(),
        format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
        padding: 6,
      };

      formatConfig = await client.numberingFormat.upsert({
        where: { entityType },
        create: {
          entityType,
          prefix: defaultCfg.prefix,
          format: defaultCfg.format,
          padding: defaultCfg.padding,
        },
        update: {},
      });
    }

    const includesMonth = formatConfig.format.includes('{MM}');
    const sequenceMonth = includesMonth ? month : 0;

    // For yearly formats (formats without {MM}), keep a continuous yearly bucket (month = 0)
    // so month rollovers never reset sequences back to 1 and collide with earlier codes.
    let initialSequenceSeed = 0;
    if (!includesMonth && typeof client.numberingSequence?.findUnique === 'function') {
      const existingYearly = await client.numberingSequence.findUnique({
        where: {
          entityType_year_month: {
            entityType,
            year,
            month: 0,
          },
        },
      });
      if (!existingYearly && typeof client.numberingSequence?.findMany === 'function') {
        const monthlyRows = await client.numberingSequence.findMany({
          where: { entityType, year },
          select: { sequence: true },
        });
        initialSequenceSeed = monthlyRows.reduce(
          (maxSeq, row) => (row.sequence > maxSeq ? row.sequence : maxSeq),
          0,
        );
      }
    }

    // Atomically increment the sequence or create if it doesn't exist for this period
    const sequenceRecord = await client.numberingSequence.upsert({
      where: {
        entityType_year_month: {
          entityType,
          year,
          month: sequenceMonth,
        },
      },
      update: {
        sequence: { increment: 1 },
      },
      create: {
        entityType,
        year,
        month: sequenceMonth,
        sequence: initialSequenceSeed + 1,
      },
    });

    // Construct the formatted string
    // e.g. format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}'
    const paddedSequence = sequenceRecord.sequence
      .toString()
      .padStart(formatConfig.padding, '0');
    const monthStr = month.toString().padStart(2, '0');

    let result = formatConfig.format;
    result = result.replace('{PREFIX}', formatConfig.prefix);
    result = result.replace('{YYYY}', year.toString());
    result = result.replace('{MM}', monthStr);
    result = result.replace('{SEQUENCE}', paddedSequence);

    return result;
  }
}
