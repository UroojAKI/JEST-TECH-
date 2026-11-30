import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePincodeLookup } from './usePincodeLookup';
import { pincodeRepository } from '../repositories/pincode.repository';

vi.mock('../repositories/pincode.repository', () => ({
  pincodeRepository: {
    lookupPincode: vi.fn(),
  },
}));

describe('usePincodeLookup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not trigger lookup when pincode has fewer than 6 digits', async () => {
    const onAutoPopulate = vi.fn();
    const { result } = renderHook(() => usePincodeLookup({ onAutoPopulate }));

    await act(async () => {
      await result.current.lookupPincode('5600');
    });

    expect(pincodeRepository.lookupPincode).not.toHaveBeenCalled();
    expect(onAutoPopulate).not.toHaveBeenCalled();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.infoMessage).toBeNull();
  });

  it('triggers lookup and calls onAutoPopulate for valid Karnataka PIN code', async () => {
    const onAutoPopulate = vi.fn();
    (pincodeRepository.lookupPincode as any).mockResolvedValueOnce({
      found: true,
      pincode: '560001',
      city: 'Bengaluru',
      district: 'Bengaluru Urban',
      state: 'Karnataka',
    });

    const { result } = renderHook(() => usePincodeLookup({ onAutoPopulate }));

    await act(async () => {
      await result.current.lookupPincode('560001');
    });

    expect(pincodeRepository.lookupPincode).toHaveBeenCalledWith('560001', expect.any(Object));
    expect(onAutoPopulate).toHaveBeenCalledWith({
      city: 'Bengaluru',
      state: 'Karnataka',
      district: 'Bengaluru Urban',
    });
    expect(result.current.isKarnataka).toBe(true);
    expect(result.current.infoMessage).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it('displays informational message and does NOT auto-populate when PIN code is not in Karnataka', async () => {
    const onAutoPopulate = vi.fn();
    (pincodeRepository.lookupPincode as any).mockResolvedValueOnce({
      found: false,
      pincode: '400001',
      message: 'PIN code not found in Karnataka postal master. Please enter City and State manually.',
    });

    const { result } = renderHook(() => usePincodeLookup({ onAutoPopulate }));

    await act(async () => {
      await result.current.lookupPincode('400001');
    });

    expect(pincodeRepository.lookupPincode).toHaveBeenCalledWith('400001', expect.any(Object));
    expect(onAutoPopulate).not.toHaveBeenCalled();
    expect(result.current.isKarnataka).toBe(false);
    expect(result.current.infoMessage).toContain('not found in Karnataka');
    expect(result.current.isLoading).toBe(false);
  });

  it('discards stale response if user types a new PIN code before first completes', async () => {
    const onAutoPopulate = vi.fn();
    let resolveFirst: (val: any) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });

    (pincodeRepository.lookupPincode as any)
      .mockImplementationOnce(() => firstPromise)
      .mockResolvedValueOnce({
        found: true,
        pincode: '575001',
        city: 'Mangaluru',
        district: 'Dakshina Kannada',
        state: 'Karnataka',
      });

    const { result } = renderHook(() => usePincodeLookup({ onAutoPopulate }));

    // Start looking up 560001
    act(() => {
      result.current.lookupPincode('560001');
    });

    // Quickly change to 575001
    await act(async () => {
      await result.current.lookupPincode('575001');
    });

    // Now resolve first promise (560001)
    await act(async () => {
      resolveFirst!({
        found: true,
        pincode: '560001',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
      });
    });

    // onAutoPopulate should only have been called with the second (latest) response: Mangaluru
    expect(onAutoPopulate).toHaveBeenCalledTimes(1);
    expect(onAutoPopulate).toHaveBeenCalledWith({
      city: 'Mangaluru',
      state: 'Karnataka',
      district: 'Dakshina Kannada',
    });
  });
});
