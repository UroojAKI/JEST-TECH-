import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { PincodeLookupResponseDto } from '../dto/pincode-lookup-response.dto';

@Injectable()
export class PincodeService {
  private readonly logger = new Logger(PincodeService.name);

  constructor(private readonly prisma: PrismaService) {}

  async lookup(rawPincode: string): Promise<PincodeLookupResponseDto> {
    const cleaned = (rawPincode || '').trim();

    // Indian PIN codes are 6-digit numbers not starting with 0
    if (!/^[1-9][0-9]{5}$/.test(cleaned)) {
      return {
        found: false,
        pincode: cleaned,
        message: 'Invalid PIN code format. PIN code must be exactly 6 digits.',
      };
    }

    try {
      const record = await this.prisma.karnatakaPincodeMaster.findUnique({
        where: {
          pincode: cleaned,
          isActive: true,
        },
      });

      if (!record) {
        return {
          found: false,
          pincode: cleaned,
          message:
            'PIN code not found in Karnataka postal master. Please enter City and State manually.',
        };
      }

      return {
        found: true,
        pincode: record.pincode,
        city: record.city,
        district: record.district,
        state: record.state || 'Karnataka',
        taluk: record.taluk,
        officeNames: record.officeNames,
      };
    } catch (err: any) {
      this.logger.error(
        `Error looking up PIN code ${cleaned}: ${err.message}`,
        err.stack,
      );
      return {
        found: false,
        pincode: cleaned,
        message:
          'Error looking up PIN code. Please enter City and State manually.',
      };
    }
  }
}
