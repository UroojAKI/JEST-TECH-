import { Module } from '@nestjs/common';
import { PincodesController } from './controllers/pincodes.controller';
import { PincodeService } from './services/pincode.service';

@Module({
  controllers: [PincodesController],
  providers: [PincodeService],
  exports: [PincodeService],
})
export class PincodesModule {}
