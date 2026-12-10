export class PincodeLookupResponseDto {
  found: boolean;
  pincode: string;
  city?: string;
  district?: string;
  state?: string;
  taluk?: string | null;
  officeNames?: string[];
  message?: string;
}
