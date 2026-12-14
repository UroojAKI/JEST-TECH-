import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuotationContactActions } from './QuotationContactActions';
import { telephonyRepository } from '../../repositories/telephony.repository';
import { toast } from 'sonner';

vi.mock('../../repositories/telephony.repository', () => ({
  telephonyRepository: {
    callQuotation: vi.fn().mockResolvedValue({ id: 'call-1', providerCallSid: 'SID-1', callStatus: 'queued' }),
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

describe('QuotationContactActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseQuote: any = {
    id: 'quote-1',
    quotationCode: 'QT-2026-12-0001',
    proposerDetails: {
      customerName: 'Prabhuling Hiremath',
      mobileNumber: '9876543210',
      alternateMobileNumber: '9123456789',
    },
    agent: {
      id: 'agent-1',
      agentCode: 'AG-101',
      user: { phone: '9988776655' },
    },
  };

  it('calls agent directly and lets user choose between two customer numbers', async () => {
    render(<QuotationContactActions quote={baseQuote} />);

    fireEvent.click(screen.getByRole('button', { name: /call agent/i }));
    await waitFor(() => {
      expect(telephonyRepository.callQuotation).toHaveBeenCalledWith('quote-1', {
        target: 'AGENT',
        phoneNumber: '9988776655',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: /call customer/i }));
    expect(screen.getByText('Choose Customer Number')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.getByText('9123456789')).toBeInTheDocument();

    fireEvent.click(screen.getByText('9123456789'));
    await waitFor(() => {
      expect(telephonyRepository.callQuotation).toHaveBeenCalledWith('quote-1', {
        target: 'CUSTOMER',
        phoneNumber: '9123456789',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: /whatsapp/i }));
    expect(toast.info).toHaveBeenCalledWith('WhatsApp integration will be enabled soon.');
  });

  it('calls directly when customer has only one phone number', async () => {
    const singleNumberQuote: any = {
      ...baseQuote,
      proposerDetails: { customerName: 'Test', mobileNumber: '9876543210' },
    };
    render(<QuotationContactActions quote={singleNumberQuote} />);

    fireEvent.click(screen.getByRole('button', { name: /call customer/i }));
    await waitFor(() => {
      expect(telephonyRepository.callQuotation).toHaveBeenCalledWith('quote-1', {
        target: 'CUSTOMER',
        phoneNumber: '9876543210',
      });
    });
  });
});
