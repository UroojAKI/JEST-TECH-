import { Test, TestingModule } from '@nestjs/testing';
import { NumberingEngineService } from './numbering-engine.service';
import { PrismaService } from '../../../../database/prisma.service';

describe('NumberingEngineService', () => {
  let service: NumberingEngineService;
  let prisma: PrismaService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NumberingEngineService,
        {
          provide: PrismaService,
          useValue: {
            numberingFormat: {
              findUnique: jest.fn(),
              upsert: jest.fn(),
            },
            numberingSequence: {
              upsert: jest.fn(),
              findUnique: jest.fn(),
              findMany: jest.fn(),
            },
          },
        },
      ],
    }).compile();

    service = module.get<NumberingEngineService>(NumberingEngineService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  it('should format numbers correctly and pad zeros', async () => {
    jest.spyOn(prisma.numberingFormat, 'findUnique').mockResolvedValue({
      entityType: 'POLICY',
      prefix: 'POL',
      format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
      padding: 6,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    jest.spyOn(prisma.numberingSequence, 'upsert').mockResolvedValue({
      entityType: 'POLICY',
      year: new Date().getFullYear(),
      month: new Date().getMonth() + 1,
      sequence: 42,
    });

    const result = await service.generateNext('POLICY');
    const expectedYear = new Date().getFullYear().toString();
    const expectedMonth = (new Date().getMonth() + 1)
      .toString()
      .padStart(2, '0');
    expect(result).toEqual(`POL-${expectedYear}-${expectedMonth}-000042`);
  });

  it('should auto-initialize default format when format is not configured', async () => {
    jest.spyOn(prisma.numberingFormat, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.numberingFormat, 'upsert').mockResolvedValue({
      entityType: 'UNKNOWN',
      prefix: 'UNKN',
      format: '{PREFIX}-{YYYY}-{MM}-{SEQUENCE}',
      padding: 6,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    jest.spyOn(prisma.numberingSequence, 'upsert').mockResolvedValue({
      entityType: 'UNKNOWN',
      year: new Date().getFullYear(),
      month: new Date().getMonth() + 1,
      sequence: 1,
    });

    const result = await service.generateNext('UNKNOWN');
    expect(result).toContain('UNKN');
  });

  it('should use continuous yearly bucket (month=0) seeded from existing monthly sequences when format has no {MM}', async () => {
    const year = new Date().getFullYear();
    jest.spyOn(prisma.numberingFormat, 'findUnique').mockResolvedValue({
      entityType: 'MOTOR_CASE',
      prefix: 'MQC',
      format: '{PREFIX}-{YYYY}-{SEQUENCE}',
      padding: 5,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    jest.spyOn(prisma.numberingSequence, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.numberingSequence, 'findMany').mockResolvedValue([
      { entityType: 'MOTOR_CASE', year, month: 10, sequence: 120 },
      { entityType: 'MOTOR_CASE', year, month: 11, sequence: 338 },
    ]);
    const upsertSpy = jest.spyOn(prisma.numberingSequence, 'upsert').mockResolvedValue({
      entityType: 'MOTOR_CASE',
      year,
      month: 0,
      sequence: 339,
    });

    const result = await service.generateNext('MOTOR_CASE');
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { entityType_year_month: { entityType: 'MOTOR_CASE', year, month: 0 } },
        create: { entityType: 'MOTOR_CASE', year, month: 0, sequence: 339 },
      }),
    );
    expect(result).toEqual(`MQC-${year}-00339`);
  });
});
