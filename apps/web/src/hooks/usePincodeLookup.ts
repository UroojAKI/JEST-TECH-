import { useState, useRef, useCallback, useEffect } from 'react';
import { pincodeRepository, PincodeLookupResult } from '../repositories/pincode.repository';

export interface UsePincodeLookupOptions {
  onAutoPopulate?: (data: { city: string; state: string; district?: string }) => void;
}

export function usePincodeLookup(options?: UsePincodeLookupOptions) {
  const [isLoading, setIsLoading] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [isKarnataka, setIsKarnataka] = useState<boolean | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const latestPincodeRef = useRef<string>('');

  // Cleanup pending requests on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const lookupPincode = useCallback(
    async (
      pincode: string,
      customPopulate?: (data: { city: string; state: string; district?: string }) => void,
    ) => {
      const cleaned = (pincode || '').replace(/\D/g, '').slice(0, 6);
      latestPincodeRef.current = cleaned;

      if (cleaned.length !== 6) {
        setInfoMessage(null);
        setIsKarnataka(null);
        setIsLoading(false);
        return;
      }

      // Cancel any ongoing lookup to prevent race conditions & stale response overwrites
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsLoading(true);
      setInfoMessage(null);

      try {
        const result: PincodeLookupResult = await pincodeRepository.lookupPincode(cleaned, {
          signal: controller.signal,
        });

        // Ensure the response matches the current input
        if (latestPincodeRef.current !== cleaned) {
          return;
        }

        if (result.found && result.city && result.state) {
          setIsKarnataka(true);
          setInfoMessage(null);
          const populateFn = customPopulate || options?.onAutoPopulate;
          if (populateFn) {
            populateFn({
              city: result.city,
              state: result.state,
              district: result.district,
            });
          }
        } else {
          setIsKarnataka(false);
          setInfoMessage(
            result.message ||
              'PIN code not found in Karnataka directory. Please enter City and State manually.',
          );
        }
      } catch (err: any) {
        if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
          return; // Ignore intentional aborts
        }
        if (latestPincodeRef.current === cleaned) {
          setIsKarnataka(false);
          setInfoMessage('Unable to lookup PIN code. Please enter City and State manually.');
        }
      } finally {
        if (latestPincodeRef.current === cleaned) {
          setIsLoading(false);
        }
      }
    },
    [options?.onAutoPopulate],
  );

  return {
    isLoading,
    infoMessage,
    isKarnataka,
    lookupPincode,
    clearInfoMessage: () => setInfoMessage(null),
  };
}
