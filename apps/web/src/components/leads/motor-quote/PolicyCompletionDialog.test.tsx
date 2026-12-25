import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PolicyCompletionDialog } from './PolicyCompletionDialog';
import { apiClient } from '../../../lib/api-client';
import { toast } from 'sonner';

vi.mock('../../../lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
  showApiErrorToast: vi.fn(),
}));

vi.mock('../../../hooks/usePincodeLookup', () => ({
  usePincodeLookup: () => ({
    isLoading: false,
    infoMessage: null,
    isKarnataka: false,
    lookupPincode: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

describe('PolicyCompletionDialog new vs existing vehicle fields', () => {
  const baseQuote = {
    id: 'quote-1',
    quotationCode: 'QT-2026-12-000900',
    totalPremium: 12000,
    insurerName: 'HDFC ERGO',
    contact: {
      firstName: 'Ravi',
      lastName: 'Patil',
      address: 'MG Road',
      city: 'Belagavi',
      state: 'Karnataka',
      pincode: '590001',
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (apiClient.post as any).mockImplementation((url: string) => {
      if (url === '/documents/upload') {
        return Promise.resolve({ data: { storageKey: 'quotes/policy.pdf' } });
      }
      if (url.endsWith('/issue')) {
        return Promise.resolve({ data: { id: 'pol-1', policyNumber: 'POL-NEW-1' } });
      }
      return Promise.resolve({ data: {} });
    });
  });

  it('keeps engine and chassis optional and allows issuance for NEW vehicles', async () => {
    const newVehicleQuote = {
      ...baseQuote,
      motorMetadata: {
        vehicleDetails: { vehicleStatus: 'NEW', makeModel: 'Honda Activa' },
      },
      calculationSnapshot: {
        inputs: { vehicleStatus: 'NEW' },
      },
    };

    (apiClient.get as any).mockImplementation((url: string) => {
      if (url.startsWith('/pos-partners/eligible')) {
        return Promise.resolve({
          data: [{ id: 'pos-1', posCode: 'POS-1', name: 'Partner 1', partnerType: 'POSP', insurerMappings: [] }],
        });
      }
      return Promise.resolve({ data: newVehicleQuote });
    });

    const onSuccess = vi.fn();
    const onClose = vi.fn();
    const { container } = render(
      <PolicyCompletionDialog isOpen quote={newVehicleQuote} onClose={onClose} onSuccess={onSuccess} />,
    );

    expect(await screen.findByText('New Vehicle — Details Optional')).toBeInTheDocument();

    const engineInput = screen.getByPlaceholderText('e.g. K12M1234567') as HTMLInputElement;
    const chassisInput = screen.getByPlaceholderText('e.g. MA3EJE12S00123456') as HTMLInputElement;
    expect(engineInput.required).toBe(false);
    expect(chassisInput.required).toBe(false);

    const posOption = await screen.findByText('— Select Mandatory Agent POS —');
    const posSelect = posOption.closest('select') as HTMLSelectElement;
    fireEvent.change(posSelect, { target: { value: 'pos-1' } });

    fireEvent.change(screen.getByPlaceholderText('Full legal name'), {
      target: { value: 'Meera Patil' },
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const pdf = new File(['%PDF-1.4'], 'policy.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [pdf] } });

    fireEvent.click(screen.getByRole('button', { name: /Issue Policy Now/i }));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        '/motor/quotes/quote-1/issue',
        expect.objectContaining({
          posPartnerId: 'pos-1',
          nomineeName: 'Meera Patil',
          engineNumber: undefined,
          chassisNumber: undefined,
          registrationNumber: undefined,
        }),
      );
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalled();
  });

  it('still requires engine and chassis numbers for EXISTING vehicles', async () => {
    const existingVehicleQuote = {
      ...baseQuote,
      registrationNumber: 'KA22AB1234',
      motorMetadata: {
        vehicleDetails: { vehicleStatus: 'EXISTING' },
      },
      calculationSnapshot: {
        inputs: { vehicleStatus: 'EXISTING' },
      },
    };

    (apiClient.get as any).mockImplementation((url: string) => {
      if (url.startsWith('/pos-partners/eligible')) {
        return Promise.resolve({
          data: [{ id: 'pos-1', posCode: 'POS-1', name: 'Partner 1', partnerType: 'POSP', insurerMappings: [] }],
        });
      }
      return Promise.resolve({ data: existingVehicleQuote });
    });

    const { container } = render(
      <PolicyCompletionDialog isOpen quote={existingVehicleQuote} onClose={vi.fn()} onSuccess={vi.fn()} />,
    );

    expect(await screen.findByText('Chassis & Engine Required')).toBeInTheDocument();

    const engineInput = screen.getByPlaceholderText('e.g. K12M1234567') as HTMLInputElement;
    const chassisInput = screen.getByPlaceholderText('e.g. MA3EJE12S00123456') as HTMLInputElement;
    expect(engineInput.required).toBe(true);
    expect(chassisInput.required).toBe(true);

    const posOption = await screen.findByText('— Select Mandatory Agent POS —');
    const posSelect = posOption.closest('select') as HTMLSelectElement;
    fireEvent.change(posSelect, { target: { value: 'pos-1' } });
    fireEvent.change(screen.getByPlaceholderText('Full legal name'), {
      target: { value: 'Meera Patil' },
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const pdf = new File(['%PDF-1.4'], 'policy.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [pdf] } });

    const form = container.querySelector('form') as HTMLFormElement;
    fireEvent.submit(form);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Engine Number and Chassis Number are mandatory for policy issuance.',
      );
    });
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it('defaults renewal startDate to day after active expiring policy instead of today', async () => {
    const futureExpiry = new Date();
    futureExpiry.setUTCDate(futureExpiry.getUTCDate() + 10);
    const futureExpiryYmd = futureExpiry.toISOString().split('T')[0];

    const expectedStartDt = new Date(futureExpiry);
    expectedStartDt.setUTCDate(expectedStartDt.getUTCDate() + 1);
    const expectedStartYmd = expectedStartDt.toISOString().split('T')[0];

    const renewalQuote = {
      ...baseQuote,
      registrationNumber: 'KA22AB9999',
      renewalOfPolicyId: 'pol-prev-1',
      motorMetadata: {
        vehicleDetails: { vehicleStatus: 'EXISTING' },
        previousPolicyDetails: { policyExpiryDate: futureExpiryYmd },
      },
      calculationSnapshot: {
        inputs: { vehicleStatus: 'EXISTING', previousPolicyExpiryDate: futureExpiryYmd },
      },
    };

    (apiClient.get as any).mockImplementation((url: string) => {
      if (url.startsWith('/pos-partners/eligible')) {
        return Promise.resolve({
          data: [{ id: 'pos-1', posCode: 'POS-1', name: 'Partner 1', partnerType: 'POSP', insurerMappings: [] }],
        });
      }
      return Promise.resolve({ data: renewalQuote });
    });

    const { container } = render(
      <PolicyCompletionDialog isOpen quote={renewalQuote} onClose={vi.fn()} onSuccess={vi.fn()} />,
    );

    const dateInputs = container.querySelectorAll('input[type="date"]');
    await waitFor(() => {
      expect((dateInputs[0] as HTMLInputElement).value).toBe(expectedStartYmd);
    });
  });
});
