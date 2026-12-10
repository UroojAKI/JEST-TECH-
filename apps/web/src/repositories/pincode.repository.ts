import { apiClient } from '../lib/api-client';

export interface PincodeLookupResult {
  found: boolean;
  pincode: string;
  city?: string;
  district?: string;
  state?: string;
  taluk?: string | null;
  officeNames?: string[];
  message?: string;
}

export const pincodeRepository = {
  async lookupPincode(
    pincode: string,
    options?: { signal?: AbortSignal },
  ): Promise<PincodeLookupResult> {
    const cleaned = (pincode || '').trim();
    if (!cleaned) {
      return {
        found: false,
        pincode: '',
        message: 'PIN code is required.',
      };
    }

    try {
      const response = await apiClient.get<PincodeLookupResult>(
        `/pincodes/lookup/${encodeURIComponent(cleaned)}`,
        { signal: options?.signal },
      );
      return response.data;
    } catch (err: any) {
      // Don't treat aborts as failures
      if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
        throw err;
      }
      return {
        found: false,
        pincode: cleaned,
        message:
          err?.response?.data?.message ||
          'Unable to lookup PIN code. Please enter City and State manually.',
      };
    }
  },
};
