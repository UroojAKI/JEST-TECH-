import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { CustomerEditRequestStatus, RoleType } from '@prisma/client';
import { CustomerEditRequestsService } from './customer-edit-requests.service';

describe('CustomerEditRequestsService', () => {
  let service: CustomerEditRequestsService;
  let prisma: any;
  let crmIdentity: any;

  const backOfficeUser: any = {
    id: 'user-bo-1',
    userId: 'user-bo-1',
    role: RoleType.BACK_OFFICE,
    companyId: 'org-1',
  };

  const agentUser: any = {
    id: 'user-agent-1',
    userId: 'user-agent-1',
    role: RoleType.AGENT,
    companyId: 'org-1',
  };

  const adminUser: any = {
    id: 'user-admin-1',
    userId: 'user-admin-1',
    role: RoleType.ADMIN,
    companyId: 'org-1',
  };

  const baseCustomer = {
    id: 'cust-1',
    customerCode: 'CUST-0001',
    companyId: 'org-1',
    contactId: 'contact-1',
    createdById: 'user-agent-1',
    firstName: 'Yash',
    lastName: 'Patil',
    mobile: '9283928392',
    email: 'yash@example.com',
    panNumber: 'ABCDE1234F',
    aadhaarNumber: null,
    addressLine1: 'MG Road',
    addressLine2: null,
    pincode: '590001',
    city: 'Belagavi',
    state: 'Karnataka',
    isVip: false,
    contact: {
      id: 'contact-1',
      phone: '9283928392',
      alternatePhone: null,
    },
    leads: [{ id: 'lead-1', agentId: 'agent-1' }],
  };

  const baseVehicle = {
    id: 'veh-1',
    vehicleCode: 'VEH-2026-000001',
    companyId: 'org-1',
    customerId: 'cust-1',
    contactId: 'contact-1',
    registrationNumber: 'KA22AB1234',
    category: 'PRIVATE_CAR',
    makeModel: 'Maruti Swift',
    fuelType: 'Petrol',
    manufactureYearMonth: '05/2023',
    engineNumber: 'ENG123',
    chassisNumber: 'CHS123',
    rtoLocation: 'KA22 - Belagavi',
  };

  const basePolicy = {
    id: 'pol-1',
    companyId: 'org-1',
    customerId: 'cust-1',
    contactId: 'contact-1',
    quotationId: 'quote-1',
    policyNumber: 'POL-OLD-100',
    actualPolicyNumber: 'POL-OLD-100',
    insurerNameSnapshot: 'HDFC ERGO',
    status: 'ACTIVE',
    startDate: new Date('2026-01-01T00:00:00.000Z'),
    effectiveDate: new Date('2026-01-01T00:00:00.000Z'),
    endDate: new Date('2026-12-31T00:00:00.000Z'),
    expiryDate: new Date('2026-12-31T00:00:00.000Z'),
    odStartDate: null,
    odExpiryDate: null,
    tpStartDate: null,
    tpExpiryDate: null,
    motorMetadata: { insurerName: 'HDFC ERGO' },
    insurerDetail: { id: 'ins-det-1', insurerName: 'HDFC ERGO' },
    quotation: { id: 'quote-1', insurerName: 'HDFC ERGO' },
  };

  beforeEach(() => {
    prisma = {
      $transaction: jest.fn((cb) => cb(prisma)),
      agent: {
        findUnique: jest.fn().mockResolvedValue({ id: 'agent-1', userId: 'user-agent-1' }),
      },
      customer: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      contact: {
        update: jest.fn(),
      },
      vehicle: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
      policy: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
      insurerPolicyDetail: {
        update: jest.fn(),
      },
      quotation: {
        update: jest.fn(),
      },
      policyHistory: {
        create: jest.fn().mockResolvedValue({}),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({}),
      },
      notification: {
        create: jest.fn().mockResolvedValue({ id: 'notif-1' }),
      },
      customerEditRequest: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
      },
    };

    crmIdentity = {
      normalizePhone: jest.fn((p: string) => p?.replace(/\D/g, '').slice(-10)),
      getPhoneVariants: jest.fn((p: string) => [p, `+91${p}`]),
    };

    service = new CustomerEditRequestsService(prisma, crmIdentity);
  });

  it('creates a PENDING multi-section edit request with only changed fields and leaves live records unchanged', async () => {
    prisma.customer.findFirst
      .mockResolvedValueOnce(baseCustomer) // loadCustomerWithScope
      .mockResolvedValueOnce(null); // unique mobile/email check
    prisma.vehicle.findFirst
      .mockResolvedValueOnce(baseVehicle) // loadCustomerVehicle
      .mockResolvedValueOnce(null); // unique plate check
    prisma.policy.findFirst
      .mockResolvedValueOnce(basePolicy) // loadCustomerPolicy
      .mockResolvedValueOnce(null); // unique policyNumber check
    prisma.customerEditRequest.findFirst.mockResolvedValueOnce(null);
    prisma.customerEditRequest.create.mockImplementation(async ({ data }: any) => ({
      id: 'req-1',
      ...data,
    }));

    const result = await service.submitEditRequest(
      'cust-1',
      {
        customer: {
          firstName: 'Yash', // unchanged
          lastName: 'Kumar', // changed
          mobile: '9876543210', // changed
        },
        vehicles: [
          {
            vehicleId: 'veh-1',
            registrationNumber: 'KA22CD5678', // changed
            makeModel: 'Maruti Swift', // unchanged
          },
        ],
        policies: [
          {
            policyId: 'pol-1',
            policyNumber: 'POL-NEW-200', // changed
            insurerName: 'ICICI Lombard', // changed
            startDate: '2026-01-01', // unchanged
            endDate: '2027-01-15', // changed
          },
        ],
      },
      backOfficeUser,
    );

    expect(result.status).toBe(CustomerEditRequestStatus.PENDING);
    expect(result.affectedSections).toEqual(['CUSTOMER', 'VEHICLE', 'POLICY']);
    expect(result.changedFields).toHaveLength(6);
    expect(result.previousValues).toEqual({
      customer: { lastName: 'Patil', mobile: '9283928392' },
      vehicles: { 'veh-1': { registrationNumber: 'KA22AB1234' } },
      policies: {
        'pol-1': {
          policyNumber: 'POL-OLD-100',
          insurerName: 'HDFC ERGO',
          endDate: '2026-12-31',
        },
      },
    });
    expect(prisma.customer.update).not.toHaveBeenCalled();
    expect(prisma.vehicle.update).not.toHaveBeenCalled();
    expect(prisma.policy.update).not.toHaveBeenCalled();
  });

  it('rejects any attempt to modify premium or financial policy fields', async () => {
    await expect(
      service.submitEditRequest(
        'cust-1',
        {
          policies: [
            {
              policyId: 'pol-1',
              premiumAmount: 15000,
            } as any,
          ],
        },
        agentUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects edit request when no values actually changed', async () => {
    prisma.customer.findFirst.mockResolvedValueOnce(baseCustomer);

    await expect(
      service.submitEditRequest(
        'cust-1',
        { customer: { firstName: 'Yash', mobile: '9283928392' } },
        agentUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('forbids non-Admin users from approving or rejecting edit requests', async () => {
    await expect(service.approveRequest('req-1', backOfficeUser)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.rejectRequest('req-1', 'Wrong value', agentUser),
    ).rejects.toThrow(ForbiddenException);
  });

  it('atomically approves a PENDING request and updates Customer, Contact, Vehicle, and Policy', async () => {
    const pendingReq = {
      id: 'req-1',
      requestCode: 'CER-2026-000001',
      companyId: 'org-1',
      customerId: 'cust-1',
      requestedById: 'user-bo-1',
      status: CustomerEditRequestStatus.PENDING,
      previousValues: {
        customer: { lastName: 'Patil', mobile: '9283928392' },
        vehicles: { 'veh-1': { registrationNumber: 'KA22AB1234' } },
        policies: {
          'pol-1': { policyNumber: 'POL-OLD-100', insurerName: 'HDFC ERGO' },
        },
      },
      proposedValues: {
        customer: { lastName: 'Kumar', mobile: '9876543210' },
        vehicles: { 'veh-1': { registrationNumber: 'KA22CD5678' } },
        policies: {
          'pol-1': { policyNumber: 'POL-NEW-200', insurerName: 'ICICI Lombard' },
        },
      },
    };

    prisma.customerEditRequest.findFirst.mockResolvedValueOnce(pendingReq);
    prisma.customerEditRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.customer.findFirst
      .mockResolvedValueOnce(baseCustomer) // liveCustomer in approve
      .mockResolvedValueOnce(null); // unique check
    prisma.vehicle.findMany.mockResolvedValueOnce([baseVehicle]);
    prisma.policy.findMany.mockResolvedValueOnce([basePolicy]);
    prisma.vehicle.findFirst.mockResolvedValueOnce(null);
    prisma.policy.findFirst
      .mockResolvedValueOnce(null) // unique policyNumber check
      .mockResolvedValueOnce(basePolicy); // applyApprovedChanges load
    prisma.customerEditRequest.findUnique.mockResolvedValueOnce({
      ...pendingReq,
      status: CustomerEditRequestStatus.APPROVED,
      reviewedById: 'user-admin-1',
    });

    const approved = await service.approveRequest('req-1', adminUser);
    expect(approved?.status).toBe(CustomerEditRequestStatus.APPROVED);
    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'cust-1' },
      data: expect.objectContaining({
        lastName: 'Kumar',
        mobile: '9876543210',
        version: { increment: 1 },
      }),
    });
    expect(prisma.contact.update).toHaveBeenCalledWith({
      where: { id: 'contact-1' },
      data: { lastName: 'Kumar', phone: '9876543210' },
    });
    expect(prisma.vehicle.update).toHaveBeenCalledWith({
      where: { id: 'veh-1' },
      data: { registrationNumber: 'KA22CD5678', status: 'EXISTING' },
    });
    expect(prisma.policy.update).toHaveBeenCalledWith({
      where: { id: 'pol-1' },
      data: expect.objectContaining({
        policyNumber: 'POL-NEW-200',
        actualPolicyNumber: 'POL-NEW-200',
        insurerNameSnapshot: 'ICICI Lombard',
      }),
    });
    expect(prisma.quotation.update).toHaveBeenCalledWith({
      where: { id: 'quote-1' },
      data: { insurerName: 'ICICI Lombard' },
    });
    expect(prisma.auditLog.create).toHaveBeenCalled();
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-bo-1',
        title: 'Edit Request Approved (CER-2026-000001)',
        entityType: 'CUSTOMER_EDIT_REQUEST',
        entityId: 'req-1',
        actionUrl: '/crm/customers/cust-1',
      }),
    });
  });

  it('prevents duplicate approvals when request is already approved', async () => {
    prisma.customerEditRequest.findFirst.mockResolvedValueOnce({
      id: 'req-1',
      companyId: 'org-1',
      status: CustomerEditRequestStatus.APPROVED,
    });

    await expect(service.approveRequest('req-1', adminUser)).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.notification.create).not.toHaveBeenCalled();
  });

  it('aborts approval with 409 Conflict if original values changed since submission', async () => {
    prisma.customerEditRequest.findFirst.mockResolvedValueOnce({
      id: 'req-1',
      requestCode: 'CER-2026-000001',
      companyId: 'org-1',
      customerId: 'cust-1',
      status: CustomerEditRequestStatus.PENDING,
      previousValues: { customer: { lastName: 'Patil' } },
      proposedValues: { customer: { lastName: 'Kumar' } },
    });
    prisma.customerEditRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.customer.findFirst.mockResolvedValueOnce({
      ...baseCustomer,
      lastName: 'SomeoneChangedThisMeanwhile',
    });

    await expect(service.approveRequest('req-1', adminUser)).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.customer.update).not.toHaveBeenCalled();
    expect(prisma.notification.create).not.toHaveBeenCalled();
  });

  it('rejects a PENDING request with reason without touching original records', async () => {
    prisma.customerEditRequest.findFirst.mockResolvedValueOnce({
      id: 'req-1',
      requestCode: 'CER-2026-000001',
      companyId: 'org-1',
      customerId: 'cust-1',
      requestedById: 'user-bo-1',
      affectedSections: ['CUSTOMER'],
      status: CustomerEditRequestStatus.PENDING,
      customer: { id: 'cust-1', customerCode: 'CUST-0001', firstName: 'Yash', lastName: 'Patil' },
    });
    prisma.customerEditRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.customerEditRequest.findUnique.mockResolvedValueOnce({
      id: 'req-1',
      status: CustomerEditRequestStatus.REJECTED,
      rejectionReason: 'Document proof missing',
    });

    const rejected = await service.rejectRequest(
      'req-1',
      'Document proof missing',
      adminUser,
    );

    expect(rejected?.status).toBe(CustomerEditRequestStatus.REJECTED);
    expect(rejected?.rejectionReason).toBe('Document proof missing');
    expect(prisma.customer.update).not.toHaveBeenCalled();
    expect(prisma.vehicle.update).not.toHaveBeenCalled();
    expect(prisma.policy.update).not.toHaveBeenCalled();
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-bo-1',
        title: 'Edit Request Rejected (CER-2026-000001)',
        entityType: 'CUSTOMER_EDIT_REQUEST',
        actionUrl: '/crm/customers/cust-1',
      }),
    });
  });
});
