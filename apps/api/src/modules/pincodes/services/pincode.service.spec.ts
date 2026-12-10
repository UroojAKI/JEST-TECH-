import { Test, TestingModule } from '@nestjs/testing';
import { PincodeService } from './pincode.service';
import { PrismaService } from '../../../database/prisma.service';

describe('PincodeService', () => {
  let service: PincodeService;
  let prisma: {
    karnatakaPincodeMaster: {
      findUnique: jest.Mock;
    };
  };

  beforeEach(async () => {
    prisma = {
      karnatakaPincodeMaster: {
        findUnique: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PincodeService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<PincodeService>(PincodeService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('lookup', () => {
    it('returns found=true with city, district, and state for valid Karnataka PIN code', async () => {
      prisma.karnatakaPincodeMaster.findUnique.mockResolvedValue({
        id: '123',
        pincode: '560001',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        taluk: 'Bengaluru Urban',
        officeNames: ['Bengaluru G.P.O.', 'Vidhana Soudha S.O'],
        isActive: true,
      });

      const result = await service.lookup('560001');

      expect(result).toEqual({
        found: true,
        pincode: '560001',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        taluk: 'Bengaluru Urban',
        officeNames: ['Bengaluru G.P.O.', 'Vidhana Soudha S.O'],
      });
      expect(prisma.karnatakaPincodeMaster.findUnique).toHaveBeenCalledWith({
        where: { pincode: '560001', isActive: true },
      });
    });

    it('returns found=false with informational message when PIN code is not in Karnataka master', async () => {
      prisma.karnatakaPincodeMaster.findUnique.mockResolvedValue(null);

      const result = await service.lookup('400001');

      expect(result.found).toBe(false);
      expect(result.pincode).toBe('400001');
      expect(result.message).toContain('not found in Karnataka postal master');
    });

    it('returns found=false when PIN code format is invalid (fewer than 6 digits)', async () => {
      const result = await service.lookup('5600');

      expect(result.found).toBe(false);
      expect(result.message).toContain('Invalid PIN code format');
      expect(prisma.karnatakaPincodeMaster.findUnique).not.toHaveBeenCalled();
    });

    it('returns found=false when PIN code starts with 0', async () => {
      const result = await service.lookup('012345');

      expect(result.found).toBe(false);
      expect(result.message).toContain('Invalid PIN code format');
      expect(prisma.karnatakaPincodeMaster.findUnique).not.toHaveBeenCalled();
    });

    it('returns found=false when PIN code contains non-digits', async () => {
      const result = await service.lookup('56000A');

      expect(result.found).toBe(false);
      expect(result.message).toContain('Invalid PIN code format');
      expect(prisma.karnatakaPincodeMaster.findUnique).not.toHaveBeenCalled();
    });

    it('gracefully handles database errors without throwing unhandled exceptions', async () => {
      prisma.karnatakaPincodeMaster.findUnique.mockRejectedValue(
        new Error('Database connection failed'),
      );

      const result = await service.lookup('560001');

      expect(result.found).toBe(false);
      expect(result.message).toContain('Error looking up PIN code');
    });
  });
});
