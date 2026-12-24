import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { RoleType } from '@prisma/client';
import { PDFDocument } from 'pdf-lib';
import { RenewalNoticePdfService } from './renewal-notice-pdf.service';

describe('RenewalNoticePdfService', () => {
  let service: RenewalNoticePdfService;
  let prisma: { policy: { findFirst: jest.Mock } };

  const adminActor = {
    userId: 'user-admin-1',
    companyId: 'comp-1',
    role: RoleType.ADMIN,
    roles: [RoleType.ADMIN],
  };

  beforeEach(() => {
    prisma = {
      policy: {
        findFirst: jest.fn(),
      },
    };
    service = new RenewalNoticePdfService(prisma as any);
  });

  it('generates a valid single-page PDF embedding the template and dynamic fields', async () => {
    prisma.policy.findFirst.mockResolvedValue({
      id: 'pol-1',
      policyNumber: 'POL-2025-001',
      actualPolicyNumber: 'OG/2025/998877',
      policyType: 'PACKAGE_COMPREHENSIVE',
      expiryDate: new Date('2026-12-30T00:00:00.000Z'),
      premiumAmount: 11200,
      actualPremium: 11200,
      createdById: 'user-agent-1',
      customer: {
        firstName: 'Ramesh',
        lastName: 'Kulkarni',
        mobile: '9876543210',
        addressLine1: 'Flat 302, Sai residency, Station Road',
        addressLine2: 'Near Bus Stand',
        city: 'Chikodi',
        state: 'Karnataka',
        pincode: '591201',
      },
      contact: {
        phone: '+91 9876543210',
        alternatePhone: '9123456789',
      },
      vehicle: {
        registrationNumber: 'KA23EN4567',
      },
      agent: {
        userId: 'user-agent-1',
        user: { firstName: 'Suresh', lastName: 'Patil' },
      },
      renewalQuotes: [
        {
          id: 'rq-1',
          status: 'SENT',
          totalPremium: 14850,
        },
      ],
      renewalTasks: [],
      motorMetadata: {},
    });

    const result = await service.generateRenewalNoticePdf('pol-1', adminActor);

    expect(result.fileName).toBe('Renewal-Notice-OG_2025_998877.pdf');
    expect(result.buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(result.data).toEqual({
      policyNumber: 'OG/2025/998877',
      customerName: 'Ramesh Kulkarni',
      vehicleNumber: 'KA23EN4567',
      policyType: 'Comprehensive (OD + TP)',
      policyExpiryDate: '30/12/2026',
      renewalPremium: '14,850',
      relationshipManager: 'Suresh Patil',
      postalAddress: {
        customerName: 'Ramesh Kulkarni',
        addressLine1: 'Flat 302, Sai residency, Station Road',
        addressLine2: 'Near Bus Stand',
        cityAndState: 'Chikodi, Karnataka',
        pincode: '591201',
        mobileNumber: '9876543210 / 9123456789',
      },
    });

    const parsed = await PDFDocument.load(result.buffer);
    expect(parsed.getPageCount()).toBe(1);
    const { width, height } = parsed.getPage(0).getSize();
    expect(Math.round(width)).toBe(842);
    expect(Math.round(height)).toBe(561);
  });

  it('never falls back to previous policy premium when renewal quotation is missing, and leaves optional missing fields blank', async () => {
    prisma.policy.findFirst.mockResolvedValue({
      id: 'pol-2',
      policyNumber: 'POL-2025-002',
      policyType: 'COMPREHENSIVE',
      expiryDate: new Date('2026-11-15T00:00:00.000Z'),
      premiumAmount: 18500,
      actualPremium: 18500,
      createdById: 'user-admin-1',
      customer: {
        firstName: 'Ananya',
        lastName: 'Deshmukh',
        addressLine1: null,
        addressLine2: null,
        city: null,
        state: null,
        pincode: null,
      },
      vehicle: {
        registrationNumber: 'NEW',
      },
      agent: null,
      quotation: {
        productType: 'MOTOR',
      },
      renewalQuotes: [
        {
          id: 'rq-rejected',
          status: 'REJECTED',
          totalPremium: 19000,
        },
      ],
      renewalTasks: [],
      motorMetadata: {},
    });

    const result = await service.generateRenewalNoticePdf('pol-2', adminActor);

    expect(result.data.renewalPremium).toBe('');
    expect(result.data.vehicleNumber).toBe('');
    expect(result.data.relationshipManager).toBe('');
    expect(result.data.postalAddress).toEqual({
      customerName: 'Ananya Deshmukh',
      addressLine1: '',
      addressLine2: '',
      cityAndState: '',
      pincode: '',
      mobileNumber: '',
    });
  });

  it('enforces tenant isolation when companyId is missing or policy belongs to another tenant', async () => {
    await expect(
      service.generateRenewalNoticePdf('pol-1', {
        ...adminActor,
        companyId: '',
      }),
    ).rejects.toThrow(ForbiddenException);

    prisma.policy.findFirst.mockResolvedValue(null);
    await expect(
      service.generateRenewalNoticePdf('pol-other', adminActor),
    ).rejects.toThrow(NotFoundException);

    expect(prisma.policy.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'pol-other',
          companyId: 'comp-1',
          deletedAt: null,
        },
      }),
    );
  });

  it('blocks an AGENT who does not own the policy or renewal task', async () => {
    prisma.policy.findFirst.mockResolvedValue({
      id: 'pol-3',
      createdById: 'other-user',
      agent: { userId: 'other-agent-user', user: { firstName: 'Other' } },
      renewalTasks: [{ agentId: 'other-agent-user' }],
    });

    await expect(
      service.generateRenewalNoticePdf('pol-3', {
        userId: 'agent-user-1',
        companyId: 'comp-1',
        role: RoleType.AGENT,
        roles: [RoleType.AGENT],
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
