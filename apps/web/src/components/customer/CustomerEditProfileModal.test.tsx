import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerEditProfileModal } from './CustomerEditProfileModal';
import { EditRequestsComparisonTable } from './EditRequestsComparisonTable';
import { customerEditRequestsRepository } from '../../repositories/customer-edit-requests.repository';
import { useAuthStore } from '../../store/auth-store';

vi.mock('../../repositories/customer-edit-requests.repository', () => ({
  customerEditRequestsRepository: {
    submitEditRequest: vi.fn(),
    applyDirectAdminEdit: vi.fn(),
  },
}));

vi.mock('../../hooks/usePincodeLookup', () => ({
  usePincodeLookup: () => ({
    isLoading: false,
    infoMessage: null,
    isKarnataka: false,
    lookupPincode: vi.fn(),
  }),
}));

vi.mock('../../hooks/useInsurers', () => ({
  useInsurers: () => ({
    insurerOptions: ['HDFC ERGO', 'ICICI Lombard', 'Bajaj Allianz'],
    insurers: [],
    activeInsurers: [],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const renderWithQuery = (ui: React.ReactElement) => {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

describe('CustomerEditProfileModal & EditRequestsComparisonTable', () => {
  const sampleCustomer: any = {
    id: 'cust-1',
    customerCode: 'CUST-0001',
    firstName: 'Yash',
    lastName: 'Patil',
    mobile: '9283928392',
    alternatePhone: '',
    email: 'yash@example.com',
    panNumber: 'ABCDE1234F',
    aadhaarNumber: '',
    addressLine1: 'MG Road',
    addressLine2: '',
    pincode: '590001',
    city: 'Belagavi',
    state: 'Karnataka',
    isVip: false,
    vehicles: [
      {
        id: 'veh-1',
        vehicleCode: 'VEH-2026-000001',
        registrationNumber: 'KA22AB1234',
        category: 'PRIVATE_CAR',
        makeModel: 'Maruti Swift',
        fuelType: 'Petrol',
        manufactureYearMonth: '05/2023',
        engineNumber: 'ENG1',
        chassisNumber: 'CHS1',
        rtoLocation: 'KA22 - Belagavi',
      },
    ],
    policies: [
      {
        id: 'pol-1',
        policyNumber: 'POL-OLD-100',
        status: 'ACTIVE',
        policyType: 'PACKAGE_COMPREHENSIVE',
        insurerName: 'HDFC ERGO',
        startDate: '2026-01-01T00:00:00.000Z',
        endDate: '2026-12-31T00:00:00.000Z',
        idv: 450000,
        odPremium: 8000,
        tpPremium: 2169,
        gstAmount: 1831,
        totalPremium: 12000,
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (customerEditRequestsRepository.submitEditRequest as any).mockResolvedValue({
      id: 'req-1',
    });
    (customerEditRequestsRepository.applyDirectAdminEdit as any).mockResolvedValue({
      appliedDirectly: true,
    });
  });

  it('shows Submit for Approval for Agent/Backoffice, locks policy financial fields, and submits only changed fields', async () => {
    useAuthStore.setState({
      user: { id: 'u-bo', role: 'BACK_OFFICE', email: 'bo@jest.in' } as any,
      isAuthenticated: true,
    });

    const onSuccess = vi.fn();
    renderWithQuery(
      <CustomerEditProfileModal
        isOpen
        customer={sampleCustomer}
        onClose={vi.fn()}
        onSuccess={onSuccess}
      />,
    );

    const submitBtn = screen.getByRole('button', { name: /Submit for Approval/i });
    expect(submitBtn).toBeDisabled();

    // Tab 1: change Last Name
    const lastNameInput = screen.getByDisplayValue('Patil');
    fireEvent.change(lastNameInput, { target: { value: 'Kumar' } });

    // Tab 2: Vehicle Details -> change Vehicle Number
    fireEvent.click(screen.getByRole('button', { name: /Vehicle Details/i }));
    const regInput = screen.getByDisplayValue('KA22AB1234');
    fireEvent.change(regInput, { target: { value: 'KA22CD5678' } });

    // Tab 3: Policy Details -> verify financial fields are read-only & change Policy Number + Insurer
    fireEvent.click(screen.getByRole('button', { name: /Policy Details/i }));
    expect(screen.getByText(/Policy Financial Breakdown \(Read-Only\)/i)).toBeInTheDocument();
    expect(screen.getByText('₹12,000')).toBeInTheDocument();

    const policyNumInput = screen.getByDisplayValue('POL-OLD-100');
    fireEvent.change(policyNumInput, { target: { value: 'POL-NEW-200' } });

    const insurerSelect = screen.getByDisplayValue('HDFC ERGO');
    fireEvent.change(insurerSelect, { target: { value: 'ICICI Lombard' } });

    const startDateInput = screen.getByLabelText('Policy Start Date') as HTMLInputElement;
    const endDateInput = screen.getByLabelText('Policy End Date') as HTMLInputElement;
    fireEvent.change(startDateInput, { target: { value: '2026-06-15' } });
    expect(endDateInput.value).toBe('2027-06-14');

    expect(submitBtn).not.toBeDisabled();
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(customerEditRequestsRepository.submitEditRequest).toHaveBeenCalledWith(
        'cust-1',
        {
          customer: { lastName: 'Kumar' },
          vehicles: [{ vehicleId: 'veh-1', registrationNumber: 'KA22CD5678' }],
          policies: [
            {
              policyId: 'pol-1',
              policyNumber: 'POL-NEW-200',
              insurerName: 'ICICI Lombard',
              startDate: '2026-06-15',
              endDate: '2027-06-14',
            },
          ],
        },
      );
    });
    expect(onSuccess).toHaveBeenCalledWith('REQUEST_SUBMITTED');
  });

  it('shows Save Changes for Admin and invokes applyDirectAdminEdit', async () => {
    useAuthStore.setState({
      user: { id: 'u-admin', role: 'ADMIN', email: 'admin@jest.in' } as any,
      isAuthenticated: true,
    });

    const onSuccess = vi.fn();
    renderWithQuery(
      <CustomerEditProfileModal
        isOpen
        customer={sampleCustomer}
        onClose={vi.fn()}
        onSuccess={onSuccess}
      />,
    );

    const saveBtn = screen.getByRole('button', { name: /Save Changes/i });
    fireEvent.change(screen.getByDisplayValue('Yash'), {
      target: { value: 'Yashwant' },
    });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(
        customerEditRequestsRepository.applyDirectAdminEdit,
      ).toHaveBeenCalledWith('cust-1', {
        customer: { firstName: 'Yashwant' },
      });
    });
    expect(onSuccess).toHaveBeenCalledWith('DIRECT');
  });

  it('renders only changed fields in EditRequestsComparisonTable', () => {
    render(
      <EditRequestsComparisonTable
        changedFields={[
          {
            section: 'CUSTOMER',
            entityId: 'cust-1',
            entityLabel: 'Yash Patil',
            field: 'mobile',
            label: 'Mobile Number',
            previousValue: '9283928392',
            newValue: '9876543210',
          },
          {
            section: 'CUSTOMER',
            entityId: 'cust-1',
            entityLabel: 'Yash Patil',
            field: 'city',
            label: 'City',
            previousValue: 'Belagavi',
            newValue: 'Belagavi',
          },
        ]}
      />,
    );

    expect(screen.getByText('Mobile Number')).toBeInTheDocument();
    expect(screen.getByText('9283928392')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.queryByText('City')).not.toBeInTheDocument();
  });
});
