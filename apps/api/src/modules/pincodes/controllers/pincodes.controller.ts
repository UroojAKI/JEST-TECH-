import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { Public } from '../../auth/decorators/public.decorator';
import { PincodeService } from '../services/pincode.service';
import { PincodeLookupResponseDto } from '../dto/pincode-lookup-response.dto';

@ApiTags('Pincodes')
@Controller('pincodes')
@UseGuards(JwtAuthGuard)
export class PincodesController {
  constructor(private readonly pincodeService: PincodeService) {}

  @Public()
  @Get('lookup/:pincode')
  @ApiOperation({
    summary: 'Look up Karnataka PIN code details for City and State auto-population',
  })
  @ApiResponse({ status: 200, description: 'PIN code lookup result' })
  async lookupPincode(
    @Param('pincode') pincode: string,
  ): Promise<PincodeLookupResponseDto> {
    return this.pincodeService.lookup(pincode);
  }

  @Public()
  @Get(':pincode')
  @ApiOperation({ summary: 'Look up Karnataka PIN code details (direct route)' })
  @ApiResponse({ status: 200, description: 'PIN code lookup result' })
  async getPincode(
    @Param('pincode') pincode: string,
  ): Promise<PincodeLookupResponseDto> {
    return this.pincodeService.lookup(pincode);
  }
}
